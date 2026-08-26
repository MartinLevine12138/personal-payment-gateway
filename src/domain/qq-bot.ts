import type { OrderRow } from '@/db/types'
import { asBufferSource, randomToken, utf8 } from '@/lib/bytes'
import { sha256Hex } from '@/lib/crypto'
import { formatCnyFromCents } from '@/lib/money'
import { maskQq } from '@/lib/qq'
import type { WorkerBindings } from '@/types/env'

const ACCESS_TOKEN_CACHE_KEY = 'qqbot:access-token'
const BIND_CODE_TTL_MS = 10 * 60 * 1000
const NOTIFICATION_BATCH_SIZE = 20
const ED25519_PKCS8_PREFIX = hexBytes('302e020100300506032b657004220420')

type QqBotWebhookPayload = {
	id?: unknown
	op?: unknown
	t?: unknown
	d?: unknown
}

type QqBotAccessToken = {
	access_token?: unknown
	expires_in?: unknown
}

type QqBotMessageResponse = {
	id?: unknown
}

type CachedAccessToken = {
	accessToken: string
	expiresAt: number
}

type NotificationRow = Pick<OrderRow, 'id' | 'qq' | 'pay_amount_cents' | 'payment_memo' | 'submitted_at'> & {
	notification_id: string
}

export type AdminQqBotStatus = {
	configured: boolean
	binding: {
		userOpenidMasked: string
		activePushEnabled: boolean
		boundAt: number
		lastEventAt: number
	} | null
}

export type QqBotWebhookResult = {
	response: Response
	dispatchNotifications: boolean
}

let cachedSigningKeys: { secret: string; privateKey: CryptoKey; publicKey?: CryptoKey } | null = null

function hexBytes(value: string): Uint8Array {
	if (!/^[0-9a-f]+$/i.test(value) || value.length % 2 !== 0) {
		throw new Error('invalid hexadecimal input')
	}
	const bytes = new Uint8Array(value.length / 2)
	for (let index = 0; index < bytes.length; index += 1) {
		bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16)
	}
	return bytes
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'content-type': 'application/json; charset=utf-8',
			'cache-control': 'no-store'
		}
	})
}

function callbackSecret(env: WorkerBindings): string {
	return (env.QQ_BOT_WEBHOOK_SECRET || env.QQ_BOT_CLIENT_SECRET || '').trim()
}

function qqBotConfigured(env: WorkerBindings): boolean {
	return Boolean(env.QQ_BOT_APP_ID?.trim() && env.QQ_BOT_CLIENT_SECRET?.trim() && callbackSecret(env))
}

function byteRepeatedSeed(secret: string): Uint8Array {
	const source = utf8(secret)
	if (source.length === 0) {
		throw new Error('QQ Bot Secret 未配置')
	}
	const seed = new Uint8Array(32)
	for (let index = 0; index < seed.length; index += 1) {
		seed[index] = source[index % source.length] ?? 0
	}
	return seed
}

async function callbackPrivateKey(secret: string): Promise<CryptoKey> {
	if (cachedSigningKeys?.secret === secret) {
		return cachedSigningKeys.privateKey
	}

	const seed = byteRepeatedSeed(secret)
	const privateKeyBytes = new Uint8Array(ED25519_PKCS8_PREFIX.length + seed.length)
	privateKeyBytes.set(ED25519_PKCS8_PREFIX)
	privateKeyBytes.set(seed, ED25519_PKCS8_PREFIX.length)
	const key = await crypto.subtle.importKey('pkcs8', asBufferSource(privateKeyBytes), 'Ed25519', true, ['sign'])
	cachedSigningKeys = { secret, privateKey: key }
	return key
}

async function callbackPublicKey(secret: string): Promise<CryptoKey> {
	if (cachedSigningKeys?.secret === secret && cachedSigningKeys.publicKey) {
		return cachedSigningKeys.publicKey
	}
	const privateKey = await callbackPrivateKey(secret)
	const jwk = await crypto.subtle.exportKey('jwk', privateKey)
	if (typeof jwk.x !== 'string') {
		throw new Error('无法生成 QQ Bot 回调公钥')
	}
	const publicKey = await crypto.subtle.importKey(
		'jwk',
		{ kty: 'OKP', crv: 'Ed25519', x: jwk.x, ext: true },
		'Ed25519',
		false,
		['verify']
	)
	cachedSigningKeys = { secret, privateKey, publicKey }
	return publicKey
}

async function signCallbackValidation(secret: string, eventTimestamp: string, plainToken: string): Promise<string> {
	const signature = await crypto.subtle.sign(
		'Ed25519',
		await callbackPrivateKey(secret),
		asBufferSource(utf8(`${eventTimestamp}${plainToken}`))
	)
	return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function verifyCallbackSignature(
	request: Request,
	body: string,
	secret: string,
	expectedAppId: string
): Promise<boolean> {
	const receivedAppId = request.headers.get('x-bot-appid')
	if (!receivedAppId || receivedAppId !== expectedAppId) {
		return false
	}
	const timestamp = request.headers.get('x-signature-timestamp')
	const signatureText = request.headers.get('x-signature-ed25519')
	if (!timestamp || !signatureText || !/^[0-9a-f]{128}$/i.test(signatureText)) {
		return false
	}
	try {
		return crypto.subtle.verify(
			'Ed25519',
			await callbackPublicKey(secret),
			asBufferSource(hexBytes(signatureText)),
			asBufferSource(utf8(`${timestamp}${body}`))
		)
	} catch {
		return false
	}
}

function asText(value: unknown, maxLength: number): string | null {
	return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : null
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function eventKey(payload: QqBotWebhookPayload): string | null {
	const eventType = asText(payload.t, 120)
	const eventId = asText(payload.id, 512)
	if (!eventType || !eventId) {
		return null
	}
	if (eventType !== 'C2C_MESSAGE_CREATE') {
		return eventId
	}

	const event = asRecord(payload.d)
	const messageId = asText(event?.id, 512)
	const messageScene = asRecord(event?.message_scene)
	const ext = Array.isArray(messageScene?.ext) ? messageScene.ext : []
	const messageIndex = ext.find((item) => typeof item === 'string' && item.startsWith('msg_idx='))
	if (messageId && typeof messageIndex === 'string') {
		return `c2c:${messageId}:${messageIndex.slice('msg_idx='.length)}`
	}
	return eventId
}

async function recordEvent(env: WorkerBindings, payload: QqBotWebhookPayload): Promise<boolean> {
	const eventId = eventKey(payload)
	const eventType = asText(payload.t, 120)
	if (!eventId || !eventType || eventId.length > 600) {
		return false
	}
	const result = await env.DB.prepare(
		`INSERT OR IGNORE INTO qq_bot_events (event_id, event_type, received_at)
     VALUES (?, ?, ?)`
	)
		.bind(eventId, eventType, Date.now())
		.run()
	return (result.meta.changes ?? 0) > 0
}

function bindingCodeFromContent(content: string): string | null {
	const match = /^bind\s+([A-Za-z0-9_-]{16,128})$/i.exec(content.trim())
	return match?.[1] ?? null
}

async function bindAdministrator(env: WorkerBindings, code: string, userOpenid: string): Promise<boolean> {
	const now = Date.now()
	const codeHash = await sha256Hex(code)
	const candidate = await env.DB.prepare(
		`SELECT admin_id FROM qq_bot_bind_codes
     WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?`
	)
		.bind(codeHash, now)
		.first<{ admin_id: string }>()
	if (!candidate) {
		return false
	}

	const consumed = await env.DB.prepare(
		`UPDATE qq_bot_bind_codes SET consumed_at = ?
     WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?`
	)
		.bind(now, codeHash, now)
		.run()
	if ((consumed.meta.changes ?? 0) === 0) {
		return false
	}

	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO qq_bot_admin_bindings (
         id, admin_id, user_openid, active_push_enabled, bound_at, last_event_at, disabled_at
       ) VALUES (?, ?, ?, 1, ?, ?, NULL)
       ON CONFLICT(admin_id) DO UPDATE SET
         user_openid = excluded.user_openid,
         active_push_enabled = 1,
         bound_at = excluded.bound_at,
         last_event_at = excluded.last_event_at,
         disabled_at = NULL`
		).bind(`qqb_${randomToken(12)}`, candidate.admin_id, userOpenid, now, now),
		env.DB.prepare(
			`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
       VALUES (?, 'qq_bot', ?, 'qq_bot.bind', NULL, ?, ?)`
		).bind(`aud_${randomToken(12)}`, candidate.admin_id, JSON.stringify({ userOpenidBound: true }), now)
	])
	return true
}

async function setPushEnabled(env: WorkerBindings, userOpenid: string, enabled: boolean): Promise<void> {
	const now = Date.now()
	await env.DB.prepare(
		`UPDATE qq_bot_admin_bindings
     SET active_push_enabled = ?, last_event_at = ?, disabled_at = ?
     WHERE user_openid = ?`
	)
		.bind(enabled ? 1 : 0, now, enabled ? null : now, userOpenid)
		.run()
}

function validationRequest(payload: QqBotWebhookPayload): { plainToken: string; eventTimestamp: string } | null {
	const data = asRecord(payload.d)
	const plainToken = asText(data?.plain_token, 512)
	const eventTimestamp = asText(data?.event_ts, 64)
	if (!plainToken || !eventTimestamp) {
		return null
	}
	return { plainToken, eventTimestamp }
}

async function readWebhookBody(request: Request): Promise<string | null> {
	if (!request.body) {
		return ''
	}
	const reader = request.body.getReader()
	const chunks: Uint8Array[] = []
	let length = 0
	try {
		while (true) {
			const next = await reader.read()
			if (next.done) {
				break
			}
			length += next.value.byteLength
			if (length > 128 * 1024) {
				await reader.cancel()
				return null
			}
			chunks.push(next.value)
		}
	} finally {
		reader.releaseLock()
	}
	const body = new Uint8Array(length)
	let offset = 0
	for (const chunk of chunks) {
		body.set(chunk, offset)
		offset += chunk.byteLength
	}
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(body)
	} catch {
		return null
	}
}

export async function handleQqBotWebhook(request: Request, env: WorkerBindings): Promise<QqBotWebhookResult> {
	if (request.method !== 'POST') {
		return { response: jsonResponse({ error: 'method_not_allowed' }, 405), dispatchNotifications: false }
	}
	const length = request.headers.get('content-length')
	if (length && (!/^\d+$/.test(length) || Number(length) > 128 * 1024)) {
		return { response: jsonResponse({ error: 'payload_too_large' }, 413), dispatchNotifications: false }
	}
	const secret = callbackSecret(env)
	if (!secret || !env.QQ_BOT_APP_ID?.trim()) {
		return { response: jsonResponse({ error: 'bot_not_configured' }, 503), dispatchNotifications: false }
	}
	const body = await readWebhookBody(request)
	if (body === null) {
		return { response: jsonResponse({ error: 'invalid_body' }, 400), dispatchNotifications: false }
	}
	const signature = request.headers.get('x-signature-ed25519')
	const timestamp = request.headers.get('x-signature-timestamp')
	if (signature || timestamp) {
		if (!(await verifyCallbackSignature(request, body, secret, env.QQ_BOT_APP_ID.trim()))) {
			return { response: jsonResponse({ error: 'invalid_signature' }, 401), dispatchNotifications: false }
		}
	}

	let payload: QqBotWebhookPayload
	try {
		payload = JSON.parse(body) as QqBotWebhookPayload
	} catch {
		return { response: jsonResponse({ error: 'invalid_json' }, 400), dispatchNotifications: false }
	}

	if (payload.op === 13) {
		const receivedAppId = request.headers.get('x-bot-appid')
		if (!receivedAppId || receivedAppId !== env.QQ_BOT_APP_ID.trim()) {
			return { response: jsonResponse({ error: 'invalid_appid' }, 401), dispatchNotifications: false }
		}
		const validation = validationRequest(payload)
		if (!validation) {
			return { response: jsonResponse({ error: 'invalid_validation' }, 400), dispatchNotifications: false }
		}
		return {
			response: jsonResponse({
				plain_token: validation.plainToken,
				signature: await signCallbackValidation(secret, validation.eventTimestamp, validation.plainToken)
			}),
			dispatchNotifications: false
		}
	}

	if (!signature || !timestamp) {
		return { response: jsonResponse({ error: 'invalid_signature' }, 401), dispatchNotifications: false }
	}
	if (payload.op !== 0 || !(await recordEvent(env, payload))) {
		return { response: jsonResponse({ ok: true }, 200), dispatchNotifications: false }
	}

	const eventType = asText(payload.t, 120)
	if (eventType === 'C2C_MESSAGE_CREATE') {
		const event = asRecord(payload.d)
		const author = asRecord(event?.author)
		const content = asText(event?.content, 2_000)
		const userOpenid = asText(author?.user_openid, 256)
		const code = content ? bindingCodeFromContent(content) : null
		if (code && userOpenid) {
			const bound = await bindAdministrator(env, code, userOpenid)
			return { response: jsonResponse({ ok: true, bound }), dispatchNotifications: bound }
		}
	}
	if (eventType === 'C2C_MSG_REJECT' || eventType === 'C2C_MSG_RECEIVE') {
		const event = asRecord(payload.d)
		const userOpenid = asText(event?.openid, 256)
		if (userOpenid) {
			await setPushEnabled(env, userOpenid, eventType === 'C2C_MSG_RECEIVE')
		}
	}

	return { response: jsonResponse({ ok: true }, 200), dispatchNotifications: false }
}

function maskOpenid(userOpenid: string): string {
	if (userOpenid.length <= 8) {
		return '****'
	}
	return `${userOpenid.slice(0, 4)}****${userOpenid.slice(-4)}`
}

export async function getAdminQqBotStatus(env: WorkerBindings, adminId: string): Promise<AdminQqBotStatus> {
	const binding = await env.DB.prepare(
		`SELECT user_openid, active_push_enabled, bound_at, last_event_at
     FROM qq_bot_admin_bindings
     WHERE admin_id = ? AND disabled_at IS NULL`
	)
		.bind(adminId)
		.first<{
			user_openid: string
			active_push_enabled: number
			bound_at: number
			last_event_at: number
		}>()
	return {
		configured: qqBotConfigured(env),
		binding: binding
			? {
					userOpenidMasked: maskOpenid(binding.user_openid),
					activePushEnabled: binding.active_push_enabled === 1,
					boundAt: binding.bound_at,
					lastEventAt: binding.last_event_at
				}
			: null
	}
}

export async function createQqBotBindCode(
	env: WorkerBindings,
	adminId: string
): Promise<{ code: string; expiresAt: number }> {
	const code = randomToken(18)
	const now = Date.now()
	const expiresAt = now + BIND_CODE_TTL_MS
	await env.DB.batch([
		env.DB.prepare('DELETE FROM qq_bot_bind_codes WHERE admin_id = ? AND consumed_at IS NULL').bind(adminId),
		env.DB.prepare(
			`INSERT INTO qq_bot_bind_codes (code_hash, admin_id, expires_at, consumed_at, created_at)
       VALUES (?, ?, ?, NULL, ?)`
		).bind(await sha256Hex(code), adminId, expiresAt, now),
		env.DB.prepare(
			`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
       VALUES (?, 'admin', ?, 'qq_bot.bind_code.create', NULL, '{}', ?)`
		).bind(`aud_${randomToken(12)}`, adminId, now)
	])
	return { code, expiresAt }
}

export async function removeQqBotBinding(env: WorkerBindings, adminId: string): Promise<void> {
	const now = Date.now()
	await env.DB.batch([
		env.DB.prepare('DELETE FROM qq_bot_admin_bindings WHERE admin_id = ?').bind(adminId),
		env.DB.prepare('DELETE FROM qq_bot_bind_codes WHERE admin_id = ? AND consumed_at IS NULL').bind(adminId),
		env.DB.prepare(
			`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
       VALUES (?, 'admin', ?, 'qq_bot.unbind', NULL, '{}', ?)`
		).bind(`aud_${randomToken(12)}`, adminId, now)
	])
}

async function getAccessToken(env: WorkerBindings): Promise<string> {
	const now = Date.now()
	try {
		const cached = await env.RATE_LIMIT.get<CachedAccessToken>(ACCESS_TOKEN_CACHE_KEY, 'json')
		if (cached && cached.expiresAt > now + 60_000) {
			return cached.accessToken
		}
	} catch {
		// A KV cache miss must not prevent a notification from being delivered.
	}

	if (!env.QQ_BOT_APP_ID?.trim() || !env.QQ_BOT_CLIENT_SECRET?.trim()) {
		throw new Error('QQ Bot AppID 或 Client Secret 未配置')
	}
	const response = await fetch('https://api.bot.qq.com/app/getAppAccessToken', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ appId: env.QQ_BOT_APP_ID.trim(), clientSecret: env.QQ_BOT_CLIENT_SECRET.trim() })
	})
	const responseText = await response.text()
	let data: QqBotAccessToken = {}
	try {
		data = JSON.parse(responseText) as QqBotAccessToken
	} catch {
		// The status and a bounded excerpt below are sufficient for diagnostics.
	}
	if (!response.ok || typeof data.access_token !== 'string' || !data.access_token) {
		throw new Error(`QQ Bot access token 获取失败（HTTP ${response.status}）：${responseText.slice(0, 160)}`)
	}
	const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : Number(data.expires_in)
	const expiresAt = now + (Number.isSafeInteger(expiresIn) && expiresIn > 60 ? expiresIn - 60 : 3_600) * 1000
	try {
		await env.RATE_LIMIT.put(ACCESS_TOKEN_CACHE_KEY, JSON.stringify({ accessToken: data.access_token, expiresAt }), {
			expirationTtl: Math.max(60, Math.floor((expiresAt - now) / 1000))
		})
	} catch {
		// The API response is still valid when KV is temporarily unavailable.
	}
	return data.access_token
}

function adminOrdersUrl(env: WorkerBindings): string | null {
	const configured = (env.APP_PUBLIC_ORIGIN || '').trim()
	if (!configured) {
		return null
	}
	try {
		const url = new URL(configured)
		if (url.protocol !== 'https:') {
			return null
		}
		return `${url.origin}/admin/orders`
	} catch {
		return null
	}
}

function notificationText(env: WorkerBindings, notification: NotificationRow): string {
	const lines = [
		'新订单待审核',
		`订单：${notification.id}`,
		`QQ：${maskQq(notification.qq)}`,
		`应收：${formatCnyFromCents(notification.pay_amount_cents)}`,
		`备注：${notification.payment_memo}`
	]
	const url = adminOrdersUrl(env)
	if (url) {
		lines.push(`审核：${url}`)
	}
	return lines.join('\n')
}

async function sendActiveTextMessage(env: WorkerBindings, userOpenid: string, content: string): Promise<string> {
	const accessToken = await getAccessToken(env)
	const response = await fetch(`https://api.bot.qq.com/v2/users/${encodeURIComponent(userOpenid)}/messages`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			authorization: `QQBot ${accessToken}`
		},
		body: JSON.stringify({ msg_type: 0, content })
	})
	const responseText = await response.text()
	let data: QqBotMessageResponse = {}
	try {
		data = JSON.parse(responseText) as QqBotMessageResponse
	} catch {
		// The HTTP status and bounded response are recorded below.
	}
	if (!response.ok || typeof data.id !== 'string' || !data.id) {
		throw new Error(`QQ Bot 消息发送失败（HTTP ${response.status}）：${responseText.slice(0, 160)}`)
	}
	return data.id
}

function safeError(error: unknown): string {
	const message = error instanceof Error ? error.message : 'QQ Bot 通知失败'
	return message.replace(/[\r\n]+/g, ' ').slice(0, 400)
}

export async function dispatchPendingQqBotNotifications(
	env: WorkerBindings,
	limit = NOTIFICATION_BATCH_SIZE
): Promise<number> {
	if (!qqBotConfigured(env)) {
		return 0
	}
	const binding = await env.DB.prepare(
		`SELECT user_openid FROM qq_bot_admin_bindings
     WHERE active_push_enabled = 1 AND disabled_at IS NULL
     ORDER BY bound_at DESC LIMIT 1`
	).first<{ user_openid: string }>()
	if (!binding) {
		return 0
	}

	const rows = await env.DB.prepare(
		`SELECT
       notifications.id AS notification_id,
       orders.id, orders.qq, orders.pay_amount_cents, orders.payment_memo, orders.submitted_at
     FROM notifications
     JOIN orders ON orders.id = notifications.order_id
     WHERE notifications.channel = 'qq_bot'
       AND notifications.status = 'PENDING'
       AND orders.status IN ('AWAITING_REVIEW', 'REVIEW_REQUIRED')
     ORDER BY notifications.created_at ASC
     LIMIT ?`
	)
		.bind(Math.min(Math.max(limit, 1), NOTIFICATION_BATCH_SIZE))
		.all<NotificationRow>()
	let sent = 0
	for (const notification of rows.results ?? []) {
		const claimed = await env.DB.prepare(
			`UPDATE notifications
       SET status = 'SENDING', attempt_count = attempt_count + 1, last_error = NULL
       WHERE id = ? AND status = 'PENDING'`
		)
			.bind(notification.notification_id)
			.run()
		if ((claimed.meta.changes ?? 0) === 0) {
			continue
		}
		try {
			const messageId = await sendActiveTextMessage(env, binding.user_openid, notificationText(env, notification))
			await env.DB.prepare(
				`UPDATE notifications
         SET status = 'SENT', qq_message_id = ?, sent_at = ?, last_error = NULL
         WHERE id = ? AND status = 'SENDING'`
			)
				.bind(messageId, Date.now(), notification.notification_id)
				.run()
			sent += 1
		} catch (error) {
			await env.DB.prepare(
				`UPDATE notifications
         SET status = 'PENDING', last_error = ?
         WHERE id = ? AND status = 'SENDING'`
			)
				.bind(safeError(error), notification.notification_id)
				.run()
		}
	}
	return sent
}
