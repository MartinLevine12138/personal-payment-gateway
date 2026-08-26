import { bytesToBase64Url, randomBytes, randomId, randomToken } from '@/lib/bytes'
import { ADMIN_APP_PAIRING_TTL_MS, ADMIN_PANEL_LINK_TTL_MS } from '@/lib/config'
import { hmacSign, sha256Hex } from '@/lib/crypto'
import { HttpError } from '@/lib/http'
import { formatCnyFromCents } from '@/lib/money'
import { maskQq } from '@/lib/qq'
import type { WorkerBindings } from '@/types/env'

import { authenticateAdministrator } from './initialization'

const PUSH_ENDPOINT = 'https://exp.host/--/api/v2/push/send'
const PAIRING_TOKEN = /^[A-Za-z0-9_-]{43}$/
const EXPO_PUSH_TOKEN = /^(?:Expo|Exponent)PushToken\[[A-Za-z0-9-]{10,250}\]$/
const NOTIFICATION_BATCH_SIZE = 20

export type AdminAppPrincipal = {
	adminId: string
	deviceId: string
}

export type AdminAppPairing = {
	pairingUri: string
	expiresAt: number
}

export type AdminAppOrder = {
	id: string
	qqMasked: string
	payAmountCents: number
	paymentMemo: string
	status: 'AWAITING_REVIEW' | 'REVIEW_REQUIRED'
	submittedAt: number | null
}

type PairingRow = {
	admin_user_id: string
}

type DeviceRow = {
	id: string
	admin_user_id: string
}

type NotificationRow = {
	notification_id: string
	order_id: string
}

type OrderPushRow = NotificationRow & {
	qq: string
	pay_amount_cents: number
	payment_memo: string
}

function appSecretHash(env: WorkerBindings, secret: string): Promise<string> {
	return hmacSign(env.SESSION_PEPPER, `admin-app:${secret}`)
}

function authorizationToken(request: Request): string {
	const value = request.headers.get('authorization')
	const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(value ?? '')
	if (!match) {
		throw new HttpError(401, 'ADMIN_APP_UNAUTHENTICATED', '管理员 App 密钥无效')
	}
	return match[1]
}

function publicOrigin(env: WorkerBindings, request: Request): string {
	const configured = env.APP_PUBLIC_ORIGIN?.trim()
	if (configured) {
		try {
			const url = new URL(configured)
			if (url.protocol === 'https:' || (env.TURNSTILE_SECRET === 'dev-bypass' && url.protocol === 'http:')) {
				return url.origin
			}
		} catch {
			// Fall back to the Worker request origin below.
		}
	}
	return new URL(request.url).origin
}

export async function createAdminAppPairing(
	env: WorkerBindings,
	adminId: string,
	request: Request
): Promise<AdminAppPairing> {
	const token = randomToken(32)
	const now = Date.now()
	const expiresAt = now + ADMIN_APP_PAIRING_TTL_MS
	await env.DB.prepare(
		`INSERT INTO admin_app_pairings (token_hash, admin_user_id, expires_at, consumed_at, created_at)
     VALUES (?, ?, ?, NULL, ?)`
	)
		.bind(await sha256Hex(token), adminId, expiresAt, now)
		.run()
	const params = new URLSearchParams({ api: publicOrigin(env, request), token })
	return { pairingUri: `payment-admin://pair?${params.toString()}`, expiresAt }
}

export async function pairAdminApp(
	env: WorkerBindings,
	pairingToken: string,
	label: string,
	username: string,
	password: string
): Promise<{ deviceSecret: string; adminId: string }> {
	if (!PAIRING_TOKEN.test(pairingToken)) {
		throw new HttpError(400, 'VALIDATION', '配对二维码无效')
	}
	const deviceLabel = label.trim().slice(0, 80) || '管理员设备'
	const now = Date.now()
	const pairingHash = await sha256Hex(pairingToken)
	const pairing = await env.DB.prepare(
		`SELECT admin_user_id FROM admin_app_pairings
     WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ?`
	)
		.bind(pairingHash, now)
		.first<PairingRow>()
	if (!pairing) {
		throw new HttpError(401, 'PAIRING_EXPIRED', '配对二维码已失效，请重新生成')
	}
	const verifiedAdminId = await authenticateAdministrator(env, username, password)
	if (verifiedAdminId !== pairing.admin_user_id) {
		throw new HttpError(401, 'ADMIN_APP_INVALID_CREDENTIALS', '管理员账号或密码不正确')
	}

	const consumed = await env.DB.prepare(
		`UPDATE admin_app_pairings SET consumed_at = ?
     WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ?`
	)
		.bind(now, pairingHash, now)
		.run()
	if ((consumed.meta.changes ?? 0) !== 1) {
		throw new HttpError(409, 'PAIRING_CONSUMED', '配对二维码已被使用')
	}

	const deviceSecret = bytesToBase64Url(randomBytes(32))
	const deviceId = randomId('aad')
	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO admin_app_devices (
         id, admin_user_id, secret_hash, label, expo_push_token, status, created_at, last_seen_at, revoked_at
       ) VALUES (?, ?, ?, ?, NULL, 'ACTIVE', ?, ?, NULL)`
		).bind(deviceId, pairing.admin_user_id, await appSecretHash(env, deviceSecret), deviceLabel, now, now),
		env.DB.prepare(
			`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
       VALUES (?, 'admin_app', ?, 'admin_app.pair', NULL, ?, ?)`
		).bind(randomId('aud'), pairing.admin_user_id, JSON.stringify({ deviceId, label: deviceLabel }), now)
	])
	return { deviceSecret, adminId: pairing.admin_user_id }
}

export async function authenticateAdminApp(request: Request, env: WorkerBindings): Promise<AdminAppPrincipal> {
	const secretHash = await appSecretHash(env, authorizationToken(request))
	const device = await env.DB.prepare(
		`SELECT admin_app_devices.id, admin_app_devices.admin_user_id
     FROM admin_app_devices
     JOIN users ON users.id = admin_app_devices.admin_user_id
     WHERE admin_app_devices.secret_hash = ?
       AND admin_app_devices.status = 'ACTIVE'
       AND users.role = 'ADMIN'
       AND users.status = 'ACTIVE'`
	)
		.bind(secretHash)
		.first<DeviceRow>()
	if (!device) {
		throw new HttpError(401, 'ADMIN_APP_UNAUTHENTICATED', '管理员 App 密钥已失效')
	}
	await env.DB.prepare('UPDATE admin_app_devices SET last_seen_at = ? WHERE id = ?').bind(Date.now(), device.id).run()
	return { adminId: device.admin_user_id, deviceId: device.id }
}

export async function registerExpoPushToken(
	env: WorkerBindings,
	principal: AdminAppPrincipal,
	token: string
): Promise<void> {
	if (!EXPO_PUSH_TOKEN.test(token)) {
		throw new HttpError(400, 'VALIDATION', 'Expo 推送令牌无效')
	}
	await env.DB.prepare(
		`UPDATE admin_app_devices
     SET expo_push_token = ?, last_seen_at = ?
     WHERE id = ? AND admin_user_id = ? AND status = 'ACTIVE'`
	)
		.bind(token, Date.now(), principal.deviceId, principal.adminId)
		.run()
}

export async function createAdminPanelLink(
	env: WorkerBindings,
	principal: AdminAppPrincipal,
	request: Request
): Promise<{ url: string; expiresAt: number }> {
	const token = randomToken(32)
	const now = Date.now()
	const expiresAt = now + ADMIN_PANEL_LINK_TTL_MS
	await env.DB.prepare(
		`INSERT INTO admin_panel_links (
       token_hash, admin_user_id, admin_app_device_id, expires_at, consumed_at, created_at
     ) VALUES (?, ?, ?, ?, NULL, ?)`
	)
		.bind(await sha256Hex(token), principal.adminId, principal.deviceId, expiresAt, now)
		.run()
	await env.DB.prepare(
		`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
     VALUES (?, 'admin_app', ?, 'admin_panel_link.create', NULL, ?, ?)`
	)
		.bind(randomId('aud'), principal.adminId, JSON.stringify({ deviceId: principal.deviceId }), now)
		.run()
	return { url: `${publicOrigin(env, request)}/admin/entry?token=${encodeURIComponent(token)}`, expiresAt }
}

export async function consumeAdminPanelLink(env: WorkerBindings, token: string): Promise<{ adminId: string }> {
	if (!PAIRING_TOKEN.test(token)) {
		throw new HttpError(404, 'NOT_FOUND', '管理员访问链接无效')
	}
	const now = Date.now()
	const hash = await sha256Hex(token)
	const link = await env.DB.prepare(
		`SELECT admin_user_id FROM admin_panel_links
     WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ?`
	)
		.bind(hash, now)
		.first<{ admin_user_id: string }>()
	if (!link) {
		throw new HttpError(401, 'ADMIN_LINK_EXPIRED', '管理员访问链接已失效')
	}
	const consumed = await env.DB.prepare(
		`UPDATE admin_panel_links SET consumed_at = ?
     WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ?`
	)
		.bind(now, hash, now)
		.run()
	if ((consumed.meta.changes ?? 0) !== 1) {
		throw new HttpError(409, 'ADMIN_LINK_CONSUMED', '管理员访问链接已被使用')
	}
	return { adminId: link.admin_user_id }
}

export async function listAdminAppOrders(env: WorkerBindings, principal: AdminAppPrincipal): Promise<AdminAppOrder[]> {
	void principal
	const result = await env.DB.prepare(
		`SELECT id, qq, pay_amount_cents, payment_memo, status, submitted_at
     FROM orders
     WHERE status IN ('AWAITING_REVIEW', 'REVIEW_REQUIRED')
     ORDER BY submitted_at DESC, id DESC
     LIMIT 50`
	).all<{
		id: string
		qq: string
		pay_amount_cents: number
		payment_memo: string
		status: 'AWAITING_REVIEW' | 'REVIEW_REQUIRED'
		submitted_at: number | null
	}>()
	return (result.results ?? []).map((order) => ({
		id: order.id,
		qqMasked: maskQq(order.qq),
		payAmountCents: order.pay_amount_cents,
		paymentMemo: order.payment_memo,
		status: order.status,
		submittedAt: order.submitted_at
	}))
}

function pushError(value: unknown): string {
	if (!value || typeof value !== 'object') {
		return 'Expo 推送服务返回无效响应'
	}
	const message = 'message' in value && typeof value.message === 'string' ? value.message : 'Expo 推送失败'
	return message.replace(/[\r\n]+/g, ' ').slice(0, 300)
}

export async function dispatchPendingAdminAppNotifications(
	env: WorkerBindings,
	limit = NOTIFICATION_BATCH_SIZE
): Promise<number> {
	const devices = await env.DB.prepare(
		`SELECT id, expo_push_token FROM admin_app_devices
     WHERE status = 'ACTIVE' AND expo_push_token IS NOT NULL
     ORDER BY last_seen_at DESC LIMIT 10`
	).all<{ id: string; expo_push_token: string }>()
	if (!devices.results?.length) {
		return 0
	}
	const notifications = await env.DB.prepare(
		`SELECT notifications.id AS notification_id, orders.id AS order_id, orders.qq, orders.pay_amount_cents, orders.payment_memo
     FROM notifications
     JOIN orders ON orders.id = notifications.order_id
     WHERE notifications.channel = 'admin_app' AND notifications.status = 'PENDING'
       AND orders.status IN ('AWAITING_REVIEW', 'REVIEW_REQUIRED')
     ORDER BY notifications.created_at ASC
     LIMIT ?`
	)
		.bind(Math.min(Math.max(limit, 1), NOTIFICATION_BATCH_SIZE))
		.all<OrderPushRow>()
	let delivered = 0
	for (const notification of notifications.results ?? []) {
		const claimed = await env.DB.prepare(
			`UPDATE notifications SET status = 'SENDING', attempt_count = attempt_count + 1, last_error = NULL
       WHERE id = ? AND status = 'PENDING'`
		)
			.bind(notification.notification_id)
			.run()
		if ((claimed.meta.changes ?? 0) !== 1) {
			continue
		}
		try {
			const response = await fetch(PUSH_ENDPOINT, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify(
					devices.results.map((device) => ({
						to: device.expo_push_token,
						title: '新订单待审核',
						body: `${formatCnyFromCents(notification.pay_amount_cents)} · ${maskQq(notification.qq)} · ${notification.payment_memo}`,
						sound: 'default',
						priority: 'high',
						data: { type: 'order-review', orderId: notification.order_id }
					}))
				)
			})
			const payload = (await response.json().catch(() => null)) as { data?: unknown[] } | null
			const hasSuccess =
				response.ok &&
				Array.isArray(payload?.data) &&
				payload.data.some((ticket) => {
					return ticket && typeof ticket === 'object' && 'status' in ticket && ticket.status === 'ok'
				})
			if (!hasSuccess) {
				throw new Error(pushError(payload))
			}
			await env.DB.prepare(
				`UPDATE notifications SET status = 'SENT', sent_at = ?, last_error = NULL
         WHERE id = ? AND status = 'SENDING'`
			)
				.bind(Date.now(), notification.notification_id)
				.run()
			delivered += 1
		} catch (error) {
			const message = error instanceof Error ? error.message.slice(0, 300) : 'Expo 推送失败'
			await env.DB.prepare(
				`UPDATE notifications SET status = 'PENDING', last_error = ?
         WHERE id = ? AND status = 'SENDING'`
			)
				.bind(message, notification.notification_id)
				.run()
		}
	}
	return delivered
}
