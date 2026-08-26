import type { OrderRow } from '@/db/types'
import { markReviewRequired } from '@/domain/review-timeout'
import { randomId } from '@/lib/bytes'
import { HttpError } from '@/lib/http'
import { maskQq } from '@/lib/qq'
import type { AdminOrder, AdminOrderList, OrderStatus } from '@/types/api'
import type { WorkerBindings } from '@/types/env'

const REVIEWABLE = new Set(['AWAITING_REVIEW', 'REVIEW_REQUIRED'])
const ORDER_PAGE_SIZE = 50

type OrderCursor = {
	createdAt: number
	id: string
}

function toAdminOrder(row: OrderRow): AdminOrder {
	return {
		id: row.id,
		qqMasked: maskQq(row.qq),
		qq: row.qq,
		productCode: row.product_code,
		payAmountCents: row.pay_amount_cents,
		paymentMemo: row.payment_memo,
		status: row.status,
		createdAt: row.created_at,
		expiresAt: row.expires_at,
		submittedAt: row.submitted_at,
		reviewedAt: row.reviewed_at,
		rejectReason: row.reject_reason,
		qrConfigId: row.qr_config_id
	}
}

export async function listAdminOrders(
	env: WorkerBindings,
	status: OrderStatus | 'open' | undefined,
	limit = ORDER_PAGE_SIZE,
	cursor?: string
): Promise<AdminOrderList> {
	await markReviewRequired(env)

	const pageSize = Math.min(Math.max(limit, 1), 100)
	const parsedCursor = parseCursor(cursor)
	let sql = 'SELECT * FROM orders'
	const binds: Array<string | number> = []
	const filters: string[] = []
	if (status === 'open') {
		filters.push(`status IN ('AWAITING_REVIEW','REVIEW_REQUIRED')`)
	} else if (status) {
		filters.push('status = ?')
		binds.push(status)
	}
	if (parsedCursor) {
		filters.push('(created_at < ? OR (created_at = ? AND id < ?))')
		binds.push(parsedCursor.createdAt, parsedCursor.createdAt, parsedCursor.id)
	}
	if (filters.length > 0) {
		sql += ` WHERE ${filters.join(' AND ')}`
	}
	sql += ' ORDER BY created_at DESC, id DESC LIMIT ?'
	binds.push(pageSize + 1)

	const rows = await env.DB.prepare(sql)
		.bind(...binds)
		.all<OrderRow>()
	const result = rows.results ?? []
	const items = result.slice(0, pageSize)
	const last = items.at(-1)

	return {
		items: items.map(toAdminOrder),
		nextCursor: result.length > pageSize && last ? encodeCursor(last) : null
	}
}

function parseCursor(cursor: string | undefined): OrderCursor | null {
	if (!cursor) {
		return null
	}
	if (cursor.length > 180) {
		throw new HttpError(400, 'VALIDATION', '分页游标无效')
	}
	try {
		const decoded = JSON.parse(atob(cursor.replace(/-/g, '+').replace(/_/g, '/'))) as Partial<OrderCursor>
		if (
			typeof decoded.createdAt !== 'number' ||
			!Number.isSafeInteger(decoded.createdAt) ||
			typeof decoded.id !== 'string' ||
			!/^[A-Za-z0-9_-]{1,80}$/.test(decoded.id)
		) {
			throw new Error('invalid cursor')
		}
		return { createdAt: decoded.createdAt, id: decoded.id }
	} catch {
		throw new HttpError(400, 'VALIDATION', '分页游标无效')
	}
}

function encodeCursor(order: OrderRow): string {
	return btoa(JSON.stringify({ createdAt: order.created_at, id: order.id }))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/g, '')
}

async function loadOrder(env: WorkerBindings, orderId: string): Promise<OrderRow> {
	const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first<OrderRow>()
	if (!order) {
		throw new HttpError(404, 'NOT_FOUND', '订单不存在')
	}
	return order
}

async function hasEntitlementForOrder(env: WorkerBindings, orderId: string): Promise<boolean> {
	return Boolean(await env.DB.prepare('SELECT id FROM entitlements WHERE order_id = ?').bind(orderId).first())
}

async function assertNoConflictingEntitlement(env: WorkerBindings, order: OrderRow): Promise<void> {
	const existing = await env.DB.prepare('SELECT order_id FROM entitlements WHERE qq = ? AND product_code = ?')
		.bind(order.qq, order.product_code)
		.first<{ order_id: string }>()
	if (existing && existing.order_id !== order.id) {
		throw new HttpError(409, 'ENTITLEMENT_EXISTS', '该 QQ 已有授权，订单未重复发放')
	}
}

export async function approveOrder(env: WorkerBindings, orderId: string, adminId: string) {
	const now = Date.now()
	const order = await loadOrder(env, orderId)

	if (order.status === 'APPROVED') {
		if (!(await hasEntitlementForOrder(env, order.id))) {
			throw new HttpError(409, 'INCONSISTENT_ORDER', '订单授权状态异常，请检查审计记录')
		}
		return { ok: true as const, idempotent: true, order: toAdminOrder(order) }
	}

	if (!REVIEWABLE.has(order.status)) {
		throw new HttpError(409, 'NOT_REVIEWABLE', '当前状态不可确认到账')
	}

	await assertNoConflictingEntitlement(env, order)
	const actionId = randomId('rev')
	let result: D1Result<unknown>[]
	try {
		result = await env.DB.batch([
			env.DB.prepare(
				`UPDATE orders
           SET status = 'APPROVED', reviewed_at = ?, reviewed_by = ?, review_action_id = ?, reject_reason = NULL,
               access_setup_token_hash = public_token_hash
           WHERE id = ? AND status IN ('AWAITING_REVIEW','REVIEW_REQUIRED')`
			).bind(now, adminId, actionId, order.id),
			env.DB.prepare(
				`INSERT INTO entitlements (id, qq, product_code, order_id, status, starts_at, created_at)
           SELECT ?, qq, product_code, id, 'ACTIVE', ?, ?
           FROM orders WHERE id = ? AND review_action_id = ?
           ON CONFLICT(order_id) DO NOTHING`
			).bind(randomId('ent'), now, now, order.id, actionId),
			env.DB.prepare(
				`UPDATE notifications SET status = 'RESOLVED', sent_at = COALESCE(sent_at, ?)
		   WHERE order_id = ? AND status IN ('PENDING', 'SENDING', 'SENT')
             AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND review_action_id = ?)`
			).bind(now, order.id, order.id, actionId),
			env.DB.prepare(
				`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
           SELECT ?, 'admin', ?, 'order.approve', ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND review_action_id = ?)`
			).bind(
				randomId('aud'),
				adminId,
				order.id,
				JSON.stringify({ qqMasked: maskQq(order.qq) }),
				now,
				order.id,
				actionId
			)
		])
	} catch (error) {
		const message = error instanceof Error ? error.message.toUpperCase() : ''
		if (message.includes('UNIQUE') || message.includes('CONSTRAINT')) {
			throw new HttpError(409, 'ENTITLEMENT_EXISTS', '该 QQ 已有授权，订单未重复发放')
		}
		throw error
	}

	if ((result[0]?.meta.changes ?? 0) === 0) {
		const latest = await loadOrder(env, orderId)
		if (latest.status === 'APPROVED') {
			if (!(await hasEntitlementForOrder(env, latest.id))) {
				throw new HttpError(409, 'INCONSISTENT_ORDER', '订单授权状态异常，请检查审计记录')
			}
			return { ok: true as const, idempotent: true, order: toAdminOrder(latest) }
		}
		throw new HttpError(409, 'CONFLICT', '审核状态已变化，请刷新后重试')
	}

	order.status = 'APPROVED'
	order.reviewed_at = now
	order.reviewed_by = adminId
	order.review_action_id = actionId
	return { ok: true as const, idempotent: false, order: toAdminOrder(order) }
}

export async function rejectOrder(env: WorkerBindings, orderId: string, adminId: string, reason: string) {
	const trimmed = reason.trim()
	if (trimmed.length < 2 || trimmed.length > 200) {
		throw new HttpError(400, 'VALIDATION', '请填写 2 到 200 字拒绝原因')
	}

	const now = Date.now()
	const order = await loadOrder(env, orderId)

	if (order.status === 'REJECTED') {
		return { ok: true as const, idempotent: true, order: toAdminOrder(order) }
	}
	if (order.status === 'APPROVED') {
		throw new HttpError(409, 'ALREADY_APPROVED', '订单已确认，不能拒绝')
	}
	if (!REVIEWABLE.has(order.status)) {
		throw new HttpError(409, 'NOT_REVIEWABLE', '当前状态不可拒绝')
	}

	const actionId = randomId('rev')
	const result = await env.DB.batch([
		env.DB.prepare(
			`UPDATE orders
       SET status = 'REJECTED', reviewed_at = ?, reviewed_by = ?, review_action_id = ?, reject_reason = ?
       WHERE id = ? AND status IN ('AWAITING_REVIEW','REVIEW_REQUIRED')`
		).bind(now, adminId, actionId, trimmed, order.id),
		env.DB.prepare(
			`UPDATE notifications SET status = 'RESOLVED', sent_at = COALESCE(sent_at, ?)
	   WHERE order_id = ? AND status IN ('PENDING', 'SENDING', 'SENT')
         AND EXISTS (SELECT 1 FROM orders WHERE id = ? AND review_action_id = ?)`
		).bind(now, order.id, order.id, actionId),
		env.DB.prepare(
			`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
       SELECT ?, 'admin', ?, 'order.reject', ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM orders WHERE id = ? AND review_action_id = ?)`
		).bind(randomId('aud'), adminId, order.id, JSON.stringify({ reason: trimmed }), now, order.id, actionId)
	])

	if ((result[0]?.meta.changes ?? 0) === 0) {
		const latest = await loadOrder(env, orderId)
		if (latest.status === 'REJECTED') {
			return { ok: true as const, idempotent: true, order: toAdminOrder(latest) }
		}
		throw new HttpError(409, 'CONFLICT', '审核状态已变化，请刷新后重试')
	}

	order.status = 'REJECTED'
	order.reviewed_at = now
	order.reviewed_by = adminId
	order.review_action_id = actionId
	order.reject_reason = trimmed
	return { ok: true as const, idempotent: false, order: toAdminOrder(order) }
}
