import type { OrderRow } from '@/db/types'
import { generatePaymentMemo } from '@/domain/memos'
import { randomId, randomToken } from '@/lib/bytes'
import { productConfig } from '@/lib/config'
import { sha256Hex, unwrapSecret, wrapSecret } from '@/lib/crypto'
import { HttpError } from '@/lib/http'
import { isValidQq } from '@/lib/qq'
import type { PublicOrder } from '@/types/api'
import type { WorkerBindings } from '@/types/env'

const OPEN_STATUSES = ['PENDING_PAYMENT', 'AWAITING_REVIEW', 'REVIEW_REQUIRED'] as const

export async function expirePendingPayments(db: D1Database, now: number, qq?: string, productCode?: string) {
	if (qq && productCode) {
		await db
			.prepare(
				`UPDATE orders
         SET status = 'EXPIRED'
         WHERE qq = ? AND product_code = ? AND status = 'PENDING_PAYMENT' AND expires_at < ?`
			)
			.bind(qq, productCode, now)
			.run()
		return
	}
	await db
		.prepare(
			`UPDATE orders
       SET status = 'EXPIRED'
       WHERE status = 'PENDING_PAYMENT' AND expires_at < ?`
		)
		.bind(now)
		.run()
}

export async function findOrderByPublicToken(env: WorkerBindings, publicToken: string): Promise<OrderRow | null> {
	const hash = await sha256Hex(publicToken)
	return env.DB.prepare('SELECT * FROM orders WHERE public_token_hash = ?').bind(hash).first<OrderRow>()
}

export function toPublicOrder(order: OrderRow, publicToken: string, reused = false): PublicOrder {
	const showQr = order.status === 'PENDING_PAYMENT'
	return {
		publicToken,
		status: order.status,
		productCode: order.product_code,
		payAmountCents: order.pay_amount_cents,
		paymentMemo: order.payment_memo,
		expiresAt: order.expires_at,
		createdAt: order.created_at,
		submittedAt: order.submitted_at,
		qrPayload: showQr ? order.qr_payload_snapshot : null,
		reused,
		rejectReason: order.status === 'REJECTED' ? order.reject_reason : null,
		accessKeySetupAvailable: order.status === 'APPROVED' && Boolean(order.access_setup_token_hash)
	}
}

export async function getPublicOrder(env: WorkerBindings, publicToken: string): Promise<PublicOrder> {
	const now = Date.now()
	const order = await findOrderByPublicToken(env, publicToken)
	if (!order) {
		throw new HttpError(404, 'NOT_FOUND', '订单不存在')
	}
	if (order.status === 'PENDING_PAYMENT' && order.expires_at < now) {
		await env.DB.prepare(
			`UPDATE orders SET status = 'EXPIRED'
       WHERE id = ? AND status = 'PENDING_PAYMENT' AND expires_at < ?`
		)
			.bind(order.id, now)
			.run()
		order.status = 'EXPIRED'
	}
	return toPublicOrder(order, publicToken)
}

export async function createOrder(env: WorkerBindings, qq: string): Promise<PublicOrder> {
	if (!isValidQq(qq)) {
		throw new HttpError(400, 'VALIDATION', '请输入 5 到 12 位 QQ 号')
	}

	const config = await productConfig(env)
	if (!config.newOrdersEnabled) {
		throw new HttpError(503, 'ORDERS_PAUSED', '暂时停止新购，已购用户仍可登录')
	}
	if (!config.ordersAccepting) {
		throw new HttpError(503, 'CAPACITY_DEGRADED', '系统当前仅保留已购访问与人工审核，请稍后再试')
	}
	if (!config.qrPayload) {
		throw new HttpError(503, 'MISCONFIG', '收款码尚未配置')
	}

	const now = Date.now()
	await expirePendingPayments(env.DB, now, qq, config.productCode)

	const entitled = await env.DB.prepare(
		`SELECT id FROM entitlements
     WHERE qq = ? AND product_code = ? AND status = 'ACTIVE'`
	)
		.bind(qq, config.productCode)
		.first()
	if (entitled) {
		throw new HttpError(409, 'ALREADY_ENTITLED', '该 QQ 已拥有此产品授权')
	}

	const open = await env.DB.prepare(
		`SELECT * FROM orders
     WHERE qq = ? AND product_code = ? AND status IN ('PENDING_PAYMENT','AWAITING_REVIEW','REVIEW_REQUIRED')
     ORDER BY created_at DESC
     LIMIT 1`
	)
		.bind(qq, config.productCode)
		.first<OrderRow>()

	if (open) {
		const existingToken = await unwrapSecret(env.COOKIE_SIGNING_KEY, open.public_token_wrapped)
		if (!existingToken) {
			throw new HttpError(409, 'RESUME_FAILED', '已有未完成订单，请使用原支付链接')
		}
		return toPublicOrder(open, existingToken, true)
	}

	for (let attempt = 0; attempt < 8; attempt += 1) {
		const publicToken = randomToken(32)
		const orderId = randomId('ord')
		const memo = generatePaymentMemo()
		try {
			await env.DB.batch([
				env.DB.prepare(
					`INSERT INTO users (
               id, qq, username, role, password_salt, password_hash, password_version, status, created_at, updated_at
             ) VALUES (?, ?, NULL, 'USER', NULL, NULL, 1, 'ACTIVE', ?, ?)
             ON CONFLICT(qq) DO UPDATE SET updated_at = excluded.updated_at`
				).bind(randomId('usr'), qq, now, now),
				env.DB.prepare(
					`INSERT INTO orders (
           id, public_token_hash, public_token_wrapped, access_setup_token_hash,
           qq, product_code, pay_amount_cents, payment_memo, qr_config_id,
           qr_payload_snapshot, status, expires_at, created_at
         ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT', ?, ?)`
				).bind(
					orderId,
					await sha256Hex(publicToken),
					await wrapSecret(env.COOKIE_SIGNING_KEY, publicToken),
					qq,
					config.productCode,
					config.payAmountCents,
					memo,
					config.qrConfigId,
					config.qrPayload,
					now + config.orderTtlMs,
					now
				)
			])

			const created = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first<OrderRow>()
			if (!created) {
				throw new HttpError(500, 'INTERNAL', '订单创建失败')
			}
			return toPublicOrder(created, publicToken)
		} catch (error) {
			const message = error instanceof Error ? `${error.message}${error.cause ?? ''}` : String(error)
			if (message.toUpperCase().includes('UNIQUE') && attempt < 7) {
				continue
			}
			throw error
		}
	}

	throw new HttpError(503, 'BUSY', '当前订单较多，请稍后重试')
}

export async function declarePaid(env: WorkerBindings, publicToken: string): Promise<PublicOrder> {
	const now = Date.now()
	const order = await findOrderByPublicToken(env, publicToken)
	if (!order) {
		throw new HttpError(404, 'NOT_FOUND', '订单不存在')
	}

	if (order.status === 'PENDING_PAYMENT' && order.expires_at < now) {
		await env.DB.prepare(
			`UPDATE orders SET status = 'EXPIRED'
       WHERE id = ? AND status = 'PENDING_PAYMENT' AND expires_at < ?`
		)
			.bind(order.id, now)
			.run()
		throw new HttpError(409, 'EXPIRED', '订单已过期，请重新下单')
	}

	if (order.status !== 'PENDING_PAYMENT') {
		if (OPEN_STATUSES.includes(order.status as (typeof OPEN_STATUSES)[number]) || order.status === 'APPROVED') {
			return toPublicOrder(order, publicToken)
		}
		throw new HttpError(409, 'NOT_PAYABLE', '当前订单无法申报付款')
	}

	const notificationId = randomId('ntf')
	const result = await env.DB.batch([
		env.DB.prepare(
			`UPDATE orders
       SET status = 'AWAITING_REVIEW', submitted_at = ?
       WHERE id = ? AND status = 'PENDING_PAYMENT'`
		).bind(now, order.id),
		env.DB.prepare(
			`INSERT OR IGNORE INTO notifications (
         id, order_id, channel, status, attempt_count, created_at
       ) VALUES (?, ?, 'qq_bot', 'PENDING', 0, ?)`
		).bind(notificationId, order.id, now),
		env.DB.prepare(
			`INSERT OR IGNORE INTO notifications (
         id, order_id, channel, status, attempt_count, created_at
       ) VALUES (?, ?, 'admin_app', 'PENDING', 0, ?)`
		).bind(randomId('ntf'), order.id, now)
	])

	const updated = result[0]?.meta.changes ?? 0
	if (updated === 0) {
		const latest = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(order.id).first<OrderRow>()
		if (!latest) {
			throw new HttpError(404, 'NOT_FOUND', '订单不存在')
		}
		return toPublicOrder(latest, publicToken)
	}

	order.status = 'AWAITING_REVIEW'
	order.submitted_at = now
	return toPublicOrder(order, publicToken)
}
