import type { SystemSettingsRow } from '@/db/types'
import { parseCents } from '@/lib/money'
import type { WorkerBindings } from '@/types/env'

export const POLL_INTERVAL_MS = 15_000
export const BODY_LIMIT_BYTES = 8_192
export const CREATE_ORDER_LIMIT = 5
export const PAID_DECLARE_LIMIT = 10
export const ADMIN_LOGIN_LIMIT = 8
export const RATE_WINDOW_SECONDS = 3_600
export const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000
export const BUYER_SESSION_TTL_MS = 24 * 60 * 60 * 1000
export const DEVICE_COOKIE_TTL_MS = 180 * 24 * 60 * 60 * 1000
export const ADMIN_APP_PAIRING_TTL_MS = 10 * 60 * 1000
export const ADMIN_PANEL_LINK_TTL_MS = 2 * 60 * 1000
export const REVIEW_REQUIRED_BATCH = 20

export type ProductConfig = {
	productCode: string
	productName: string
	payAmountCents: number
	orderTtlMs: number
	reviewTtlMs: number
	newOrdersEnabled: boolean
	qrPayload: string
	qrConfigId: string
	turnstileSiteKey: string
	appOrigins: string[]
	ordersAccepting: boolean
}

function duration(value: string, fallback: number): number {
	const parsed = Number.parseInt(value, 10)
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export function boundedInteger(value: string | undefined, fallback: number, min: number, max: number): number {
	const parsed = Number.parseInt(value ?? '', 10)
	return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback
}

export function pbkdf2Iterations(env: WorkerBindings): number {
	return boundedInteger(env.PBKDF2_ITERATIONS, 60_000, 10_000, 200_000)
}

export function maxActiveDevices(env: WorkerBindings): number {
	return boundedInteger(env.MAX_ACTIVE_DEVICES, 2, 1, 5)
}

function appOrigins(env: WorkerBindings): string[] {
	const configured = (env.APP_ORIGIN || '')
		.split(',')
		.map((item) => item.trim())
		.filter(Boolean)

	// `next dev` serves the browser UI separately from the local Worker.
	if (env.TURNSTILE_SECRET === 'dev-bypass') {
		configured.push('http://localhost:3000', 'http://127.0.0.1:3000')
	}

	return [...new Set(configured)]
}

function environmentProductConfig(env: WorkerBindings): ProductConfig {
	return {
		productCode: env.PRODUCT_CODE || 'bootloader-unlock',
		productName: env.PRODUCT_NAME || '设备解锁授权',
		payAmountCents: parseCents(env.PAY_AMOUNT_CENTS, 3990),
		orderTtlMs: duration(env.ORDER_TTL_MS, 15 * 60 * 1000),
		reviewTtlMs: duration(env.REVIEW_TTL_MS, 30 * 60 * 1000),
		newOrdersEnabled: env.NEW_ORDERS_ENABLED !== 'false',
		qrPayload: env.WECHAT_QR_PAYLOAD,
		qrConfigId: env.WECHAT_QR_CONFIG_ID || 'wechat-primary',
		turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
		appOrigins: appOrigins(env),
		ordersAccepting: env.CAPACITY_MODE?.toLowerCase() !== 'degraded'
	}
}

export async function productConfig(env: WorkerBindings): Promise<ProductConfig> {
	const defaults = environmentProductConfig(env)
	const saved = await env.DB.prepare('SELECT * FROM system_settings WHERE id = 1').first<SystemSettingsRow>()
	if (!saved) {
		return defaults
	}
	return {
		...defaults,
		productName: saved.product_name,
		payAmountCents: saved.pay_amount_cents,
		orderTtlMs: saved.order_ttl_ms,
		reviewTtlMs: saved.review_ttl_ms,
		newOrdersEnabled: saved.new_orders_enabled === 1,
		qrPayload: saved.qr_payload,
		qrConfigId: saved.qr_config_id
	}
}
