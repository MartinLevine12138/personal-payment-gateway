/// <reference types="@cloudflare/workers-types" />

import { Hono } from 'hono'

import {
	authenticateAdminApp,
	consumeAdminPanelLink,
	createAdminAppPairing,
	createAdminPanelLink,
	dispatchPendingAdminAppNotifications,
	listAdminAppOrders,
	pairAdminApp,
	registerExpoPushToken
} from '@/domain/admin-app'
import { exportAuditLogs, listBuyerDevices, revokeBuyerDevice, runSessionRotationDrill } from '@/domain/admin-security'
import { approveOrder, listAdminOrders, rejectOrder } from '@/domain/approvals'
import { currentEntitlements, loginBuyer, revokeBuyerSession, setAccessKey } from '@/domain/buyer-auth'
import { getInitializationStatus, initializeAdministrator } from '@/domain/initialization'
import { createOrder, declarePaid, getPublicOrder } from '@/domain/orders'
import {
	createQqBotBindCode,
	dispatchPendingQqBotNotifications,
	getAdminQqBotStatus,
	handleQqBotWebhook,
	removeQqBotBinding
} from '@/domain/qq-bot'
import { markReviewRequired } from '@/domain/review-timeout'
import { getAdminSettings, saveAdminSettings } from '@/domain/settings'
import { randomId } from '@/lib/bytes'
import {
	ADMIN_LOGIN_LIMIT,
	BODY_LIMIT_BYTES,
	CREATE_ORDER_LIMIT,
	PAID_DECLARE_LIMIT,
	POLL_INTERVAL_MS,
	productConfig
} from '@/lib/config'
import { HttpError, errorJson, noStore } from '@/lib/http'
import {
	authorizeBuyer,
	clearBuyerSession,
	readBuyerDeviceToken,
	requireBuyer,
	writeBuyerLogin
} from '@/middleware/buyer-session'
import { clientIp, consumeRateLimit } from '@/middleware/rate-limit'
import { protectMutations, secureResponse, securityHeaders } from '@/middleware/security'
import {
	authorizeAdmin,
	clearAdminSession,
	requireAdmin,
	revokeAdminSession,
	writeAdminSession
} from '@/middleware/session'
import { verifyTurnstile } from '@/middleware/turnstile'
import type { AdminSettingsInput, OrderStatus } from '@/types/api'
import type { AppEnv, WorkerBindings } from '@/types/env'

const app = new Hono<AppEnv>()

app.use('/api/*', securityHeaders)
app.use('/api/*', async (c, next) => {
	if (c.req.path === '/api/qqbot/webhook' || c.req.path.startsWith('/api/admin-app/')) {
		await next()
		return
	}
	await protectMutations(c, next)
})

app.onError((error, c) => {
	if (error instanceof HttpError) {
		return c.json(errorJson(error), error.status, noStore)
	}
	console.error(error)
	return c.json(errorJson({ code: 'INTERNAL', message: '服务暂时不可用' }), 500, noStore)
})

async function readJson(c: { req: { raw: Request } }): Promise<Record<string, unknown>> {
	try {
		const contentType = c.req.raw.headers.get('content-type') ?? ''
		if (contentType.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
			throw new HttpError(415, 'UNSUPPORTED_TYPE', '请使用 JSON 提交')
		}
		const raw = await readRequestBody(c.req.raw)
		const parsed = JSON.parse(raw) as unknown
		if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
			throw new HttpError(400, 'INVALID_JSON', 'JSON 必须是对象')
		}
		return parsed as Record<string, unknown>
	} catch (error) {
		if (error instanceof HttpError) {
			throw error
		}
		throw new HttpError(400, 'INVALID_JSON', 'JSON 无效')
	}
}

async function readRequestBody(request: Request): Promise<string> {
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
			if (length > BODY_LIMIT_BYTES) {
				await reader.cancel()
				throw new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求过大')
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
	return new TextDecoder('utf-8', { fatal: true }).decode(body)
}

function onlyFields(body: Record<string, unknown>, allowed: readonly string[]): void {
	const allowedSet = new Set(allowed)
	for (const key of Object.keys(body)) {
		if (!allowedSet.has(key)) {
			throw new HttpError(400, 'VALIDATION', '请求包含不允许的字段')
		}
	}
}

function optionalString(body: Record<string, unknown>, key: string, maxLength = BODY_LIMIT_BYTES): string | undefined {
	const value = body[key]
	if (value === undefined) {
		return undefined
	}
	if (typeof value !== 'string' || value.length > maxLength) {
		throw new HttpError(400, 'VALIDATION', `${key} 格式不正确`)
	}
	return value
}

function parseLimit(value: string | undefined): number {
	if (value === undefined) {
		return 50
	}
	if (!/^\d{1,3}$/.test(value)) {
		throw new HttpError(400, 'VALIDATION', '分页大小无效')
	}
	const limit = Number(value)
	if (limit < 1 || limit > 100) {
		throw new HttpError(400, 'VALIDATION', '分页大小无效')
	}
	return limit
}

app.get('/api/health', (c) => c.json({ ok: true }, 200, noStore))

app.get('/api/config', async (c) => {
	const config = await productConfig(c.env)
	return c.json(
		{
			productCode: config.productCode,
			productName: config.productName,
			payAmountCents: config.payAmountCents,
			orderTtlMs: config.orderTtlMs,
			pollIntervalMs: POLL_INTERVAL_MS,
			turnstileSiteKey: config.turnstileSiteKey || null,
			turnstileRequired: c.env.TURNSTILE_SECRET !== 'dev-bypass',
			newOrdersEnabled: config.newOrdersEnabled && config.ordersAccepting
		},
		200,
		noStore
	)
})

app.get('/api/initialization/status', async (c) => c.json(await getInitializationStatus(c.env), 200, noStore))

app.post('/api/initialization/admin', async (c) => {
	const body = await readJson(c)
	onlyFields(body, ['username', 'password', 'initializationSecret'])
	const initialized = await initializeAdministrator(c.env, {
		username: optionalString(body, 'username', 40) ?? '',
		password: optionalString(body, 'password', 128) ?? '',
		initializationSecret: optionalString(body, 'initializationSecret', 256) ?? ''
	})
	const pairing = await createAdminAppPairing(c.env, initialized.adminId, c.req.raw)
	return c.json({ ok: true, pairing }, 201, noStore)
})

app.post('/api/orders', async (c) => {
	const body = await readJson(c)
	onlyFields(body, ['qq', 'turnstileToken'])
	const qq = (optionalString(body, 'qq', 20) ?? '').trim()
	const ip = clientIp(c.req.raw)
	await verifyTurnstile(c.env, body.turnstileToken, ip)
	await consumeRateLimit(c.env, `create:${ip}:${qq || 'none'}`, CREATE_ORDER_LIMIT)
	const order = await createOrder(c.env, qq)
	return c.json(order, 201, noStore)
})

app.get('/api/orders/:publicToken', async (c) => {
	const order = await getPublicOrder(c.env, parsePublicToken(c.req.param('publicToken')))
	return c.json(order, 200, noStore)
})

app.post('/api/orders/:publicToken/paid', async (c) => {
	const body = await readJson(c)
	onlyFields(body, ['turnstileToken'])
	const ip = clientIp(c.req.raw)
	const token = parsePublicToken(c.req.param('publicToken'))
	await verifyTurnstile(c.env, body.turnstileToken, ip)
	await consumeRateLimit(c.env, `paid:${ip}:${token.slice(0, 12)}`, PAID_DECLARE_LIMIT)
	const order = await declarePaid(c.env, token)
	c.executionCtx.waitUntil(dispatchPendingQqBotNotifications(c.env))
	c.executionCtx.waitUntil(dispatchPendingAdminAppNotifications(c.env))
	return c.json(order, 200, noStore)
})

app.post('/api/qqbot/webhook', async (c) => {
	const result = await handleQqBotWebhook(c.req.raw, c.env)
	if (result.dispatchNotifications) {
		c.executionCtx.waitUntil(dispatchPendingQqBotNotifications(c.env))
	}
	return result.response
})

app.post('/api/auth/set-access-key', async (c) => {
	const body = await readJson(c)
	onlyFields(body, ['publicToken', 'accessKey'])
	await setAccessKey(
		c.env,
		optionalString(body, 'publicToken', 100) ?? '',
		optionalString(body, 'accessKey', 128) ?? ''
	)
	return c.json({ ok: true }, 200, noStore)
})

app.post('/api/auth/login', async (c) => {
	const body = await readJson(c)
	onlyFields(body, ['qq', 'accessKey', 'fingerprint', 'turnstileToken'])
	const qq = (optionalString(body, 'qq', 20) ?? '').trim()
	const ip = clientIp(c.req.raw)
	await verifyTurnstile(c.env, body.turnstileToken, ip)
	await consumeRateLimit(c.env, `buyer-login:${ip}:${qq || 'none'}`, 8)
	const tokens = await loginBuyer(c.env, {
		qq,
		accessKey: optionalString(body, 'accessKey', 128) ?? '',
		fingerprint: optionalString(body, 'fingerprint', 1_000) ?? '',
		existingDeviceToken: await readBuyerDeviceToken(c.req.raw, c.env)
	})
	await writeBuyerLogin(c, tokens)
	return c.json({ ok: true, qq }, 200, noStore)
})

app.post('/api/auth/logout', requireBuyer, async (c) => {
	const body = await readJson(c)
	onlyFields(body, [])
	await revokeBuyerSession(c.env, c.get('buyerSessionHash') ?? '')
	clearBuyerSession(c)
	return c.json({ ok: true }, 200, noStore)
})

app.get('/api/entitlements/me', requireBuyer, async (c) => {
	return c.json(
		{ qq: c.get('buyerQq'), entitlements: await currentEntitlements(c.env, c.get('buyerQq') ?? '') },
		200,
		noStore
	)
})

app.post('/api/admin/login', () => {
	throw new HttpError(410, 'ADMIN_APP_REQUIRED', '请使用管理员 App 获取一次性后台访问链接')
})

app.post('/api/admin/logout', requireAdmin, async (c) => {
	const body = await readJson(c)
	onlyFields(body, [])
	await revokeAdminSession(c)
	clearAdminSession(c)
	await writeAdminAudit(c.env, 'admin.logout', c.get('adminId') ?? 'admin')
	return c.json({ ok: true }, 200, noStore)
})

app.get('/api/admin/session', requireAdmin, (c) => c.json({ ok: true, adminId: c.get('adminId') }, 200, noStore))

app.post('/api/admin-app/pair', async (c) => {
	const body = await readJson(c)
	onlyFields(body, ['pairingToken', 'label', 'username', 'password'])
	const username = optionalString(body, 'username', 40) ?? ''
	await consumeRateLimit(c.env, `admin-app-pair:${clientIp(c.req.raw)}:${username.trim() || 'none'}`, ADMIN_LOGIN_LIMIT)
	return c.json(
		await pairAdminApp(
			c.env,
			optionalString(body, 'pairingToken', 100) ?? '',
			optionalString(body, 'label', 80) ?? '',
			username,
			optionalString(body, 'password', 128) ?? ''
		),
		201,
		noStore
	)
})

app.post('/api/admin-app/push-token', async (c) => {
	const body = await readJson(c)
	onlyFields(body, ['expoPushToken'])
	const principal = await authenticateAdminApp(c.req.raw, c.env)
	await registerExpoPushToken(c.env, principal, optionalString(body, 'expoPushToken', 300) ?? '')
	return c.json({ ok: true }, 200, noStore)
})

app.post('/api/admin-app/panel-link', async (c) => {
	const body = await readJson(c)
	onlyFields(body, [])
	const principal = await authenticateAdminApp(c.req.raw, c.env)
	return c.json(await createAdminPanelLink(c.env, principal, c.req.raw), 201, noStore)
})

app.get('/api/admin-app/orders', async (c) => {
	const principal = await authenticateAdminApp(c.req.raw, c.env)
	return c.json({ items: await listAdminAppOrders(c.env, principal) }, 200, noStore)
})

app.get('/api/admin/qq-bot', requireAdmin, async (c) => {
	return c.json(await getAdminQqBotStatus(c.env, c.get('adminId') ?? 'admin'), 200, noStore)
})

app.post('/api/admin/qq-bot/bind-code', requireAdmin, async (c) => {
	const body = await readJson(c)
	onlyFields(body, [])
	return c.json(await createQqBotBindCode(c.env, c.get('adminId') ?? 'admin'), 201, noStore)
})

app.delete('/api/admin/qq-bot/binding', requireAdmin, async (c) => {
	await removeQqBotBinding(c.env, c.get('adminId') ?? 'admin')
	return c.json({ ok: true }, 200, noStore)
})

app.get('/api/admin/orders', requireAdmin, async (c) => {
	const raw = c.req.query('status') ?? 'open'
	const status = parseAdminStatus(raw)
	const list = await listAdminOrders(c.env, status, parseLimit(c.req.query('limit')), c.req.query('cursor'))
	return c.json(list, 200, noStore)
})

app.get('/api/admin/devices', requireAdmin, async (c) => {
	return c.json({ items: await listBuyerDevices(c.env, c.req.query('qq')) }, 200, noStore)
})

app.post('/api/admin/devices/:id/revoke', requireAdmin, async (c) => {
	const body = await readJson(c)
	onlyFields(body, ['confirm'])
	if (body.confirm !== true) {
		throw new HttpError(400, 'CONFIRM_REQUIRED', '请确认撤销此设备')
	}
	await revokeBuyerDevice(c.env, c.req.param('id'), c.get('adminId') ?? '')
	return c.json({ ok: true }, 200, noStore)
})

app.get('/api/admin/audit/export', requireAdmin, async (c) => {
	const data = await exportAuditLogs(c.env)
	return new Response(JSON.stringify(data), {
		status: 200,
		headers: {
			...noStore,
			'content-type': 'application/json; charset=utf-8',
			'content-disposition': 'attachment; filename="audit-logs.json"'
		}
	})
})

app.post('/api/admin/security/session-rotation-drill', requireAdmin, async (c) => {
	const body = await readJson(c)
	onlyFields(body, ['confirm'])
	if (body.confirm !== true) {
		throw new HttpError(400, 'CONFIRM_REQUIRED', '请确认执行会话轮换演练')
	}
	await runSessionRotationDrill(c.env, c.get('adminId') ?? '')
	clearAdminSession(c)
	return c.json({ ok: true }, 200, noStore)
})

app.get('/api/admin/settings', requireAdmin, async (c) => {
	return c.json(await getAdminSettings(c.env), 200, noStore)
})

app.put('/api/admin/settings', requireAdmin, async (c) => {
	const body = await readJson(c)
	onlyFields(body, [
		'productName',
		'payAmountCents',
		'qrPayload',
		'qrConfigId',
		'orderTtlMinutes',
		'reviewTtlMinutes',
		'newOrdersEnabled'
	])
	const settings = await saveAdminSettings(c.env, c.get('adminId') ?? 'admin', body as AdminSettingsInput)
	return c.json(settings, 200, noStore)
})

app.post('/api/admin/orders/:id/approve', requireAdmin, async (c) => {
	const body = await readJson(c)
	onlyFields(body, ['confirm'])
	if (body.confirm !== true) {
		throw new HttpError(400, 'CONFIRM_REQUIRED', '请二次确认已核对应收金额与备注码')
	}
	const result = await approveOrder(c.env, parseOrderId(c.req.param('id')), c.get('adminId') ?? 'admin')
	return c.json(result, 200, noStore)
})

app.post('/api/admin/orders/:id/reject', requireAdmin, async (c) => {
	const body = await readJson(c)
	onlyFields(body, ['reason'])
	const result = await rejectOrder(
		c.env,
		parseOrderId(c.req.param('id')),
		c.get('adminId') ?? 'admin',
		optionalString(body, 'reason', 200) ?? ''
	)
	return c.json(result, 200, noStore)
})

app.get('/admin/entry', async (c) => {
	const token = c.req.query('token') ?? ''
	const principal = await consumeAdminPanelLink(c.env, token)
	await writeAdminSession(c, principal.adminId)
	return c.redirect('/admin/orders', 302)
})

async function writeAdminAudit(env: WorkerBindings, action: string, actorId = 'admin'): Promise<void> {
	await env.DB.prepare(
		`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
     VALUES (?, 'admin', ?, ?, NULL, '{}', ?)`
	)
		.bind(randomId('aud'), actorId, action, Date.now())
		.run()
}

function parseAdminStatus(raw: string): OrderStatus | 'open' | undefined {
	if (raw === 'open' || raw === 'all') {
		return raw === 'all' ? undefined : 'open'
	}
	const mapped = raw.toUpperCase() as OrderStatus
	const allowed: OrderStatus[] = [
		'PENDING_PAYMENT',
		'AWAITING_REVIEW',
		'APPROVED',
		'REJECTED',
		'EXPIRED',
		'REVIEW_REQUIRED'
	]
	if (allowed.includes(mapped)) {
		return mapped
	}
	throw new HttpError(400, 'VALIDATION', '订单状态筛选无效')
}

function parsePublicToken(token: string): string {
	if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
		throw new HttpError(404, 'NOT_FOUND', '订单不存在')
	}
	return token
}

function parseOrderId(orderId: string): string {
	if (!/^ord_[a-f0-9]{32}$/.test(orderId)) {
		throw new HttpError(404, 'NOT_FOUND', '订单不存在')
	}
	return orderId
}

async function serveAssets(request: Request, env: WorkerBindings, pathname?: string): Promise<Response | null> {
	if (!env.ASSETS) {
		return null
	}
	const url = new URL(request.url)
	if (pathname) {
		url.pathname = pathname
	}
	return env.ASSETS.fetch(new Request(url, request))
}

const worker = {
	fetch: async (request: Request, env: WorkerBindings, ctx: ExecutionContext) => {
		const url = new URL(request.url)
		let response: Response
		if (url.pathname.startsWith('/api/')) {
			response = await app.fetch(request, env, ctx)
		} else if (url.pathname === '/admin/entry') {
			response = await app.fetch(request, env, ctx)
		} else if (request.method === 'GET' || request.method === 'HEAD') {
			if (/^\/admin\/(?:orders|settings|devices|qq-bot)$/.test(url.pathname)) {
				try {
					await authorizeAdmin(request, env)
				} catch {
					return secureResponse(Response.redirect(new URL('/admin/login', url), 302), false)
				}
			}
			if (url.pathname === '/bootloader-unlock') {
				try {
					const buyer = await authorizeBuyer(request, env)
					const code = url.searchParams.get('code')
					if (!code || code !== buyer.qq) {
						return secureResponse(Response.redirect(new URL('/', url), 302), false)
					}
				} catch {
					const next = `${url.pathname}${url.search}`
					return secureResponse(Response.redirect(new URL(`/login?next=${encodeURIComponent(next)}`, url), 302), false)
				}
			}
			const payMatch = url.pathname.match(/^\/pay\/([^/]+)$/)
			if (payMatch) {
				const asset = await serveAssets(request, env, '/pay')
				if (asset) {
					return secureResponse(asset, false)
				}
			}
			const orderMatch = url.pathname.match(/^\/order\/([^/]+)$/)
			if (orderMatch) {
				const asset = await serveAssets(request, env, '/order')
				if (asset) {
					return secureResponse(asset, false)
				}
			}
			const asset = await serveAssets(request, env)
			response = asset ?? (await app.fetch(request, env, ctx))
		} else {
			response = await app.fetch(request, env, ctx)
		}
		return secureResponse(response, url.pathname.startsWith('/api/'))
	},
	scheduled: async (_event: ScheduledEvent, env: WorkerBindings) => {
		await markReviewRequired(env)
		await dispatchPendingQqBotNotifications(env)
		await dispatchPendingAdminAppNotifications(env)
	}
}

export default worker
