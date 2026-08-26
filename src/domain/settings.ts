import { randomId } from '@/lib/bytes'
import { type ProductConfig, productConfig } from '@/lib/config'
import { HttpError } from '@/lib/http'
import type { AdminSettings, AdminSettingsInput } from '@/types/api'
import type { WorkerBindings } from '@/types/env'

const MINUTE_MS = 60_000
const MAX_PRODUCT_NAME_LENGTH = 80
const MAX_QR_PAYLOAD_LENGTH = 4_096
const MAX_QR_CONFIG_ID_LENGTH = 80
const MAX_AMOUNT_CENTS = 10_000_000
const MAX_ORDER_TTL_MINUTES = 24 * 60
const MAX_REVIEW_TTL_MINUTES = 7 * 24 * 60

function toAdminSettings(config: ProductConfig): AdminSettings {
	return {
		productCode: config.productCode,
		productName: config.productName,
		payAmountCents: config.payAmountCents,
		qrPayload: config.qrPayload,
		qrConfigId: config.qrConfigId,
		orderTtlMinutes: Math.max(1, Math.round(config.orderTtlMs / MINUTE_MS)),
		reviewTtlMinutes: Math.max(1, Math.round(config.reviewTtlMs / MINUTE_MS)),
		newOrdersEnabled: config.newOrdersEnabled
	}
}

function requiredText(value: unknown, label: string, maxLength: number): string {
	if (typeof value !== 'string') {
		throw new HttpError(400, 'VALIDATION', `${label}不能为空`)
	}
	const normalized = value.trim()
	if (!normalized || normalized.length > maxLength || /[\r\n]/.test(normalized)) {
		throw new HttpError(400, 'VALIDATION', `${label}格式不正确`)
	}
	return normalized
}

function integerInRange(value: unknown, label: string, min: number, max: number): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
		throw new HttpError(400, 'VALIDATION', `${label}必须在 ${min} 到 ${max} 之间`)
	}
	return value
}

function validate(input: AdminSettingsInput) {
	if (typeof input.newOrdersEnabled !== 'boolean') {
		throw new HttpError(400, 'VALIDATION', '新订单开关格式不正确')
	}
	return {
		productName: requiredText(input.productName, '商品名称', MAX_PRODUCT_NAME_LENGTH),
		payAmountCents: integerInRange(input.payAmountCents, '金额（分）', 1, MAX_AMOUNT_CENTS),
		qrPayload: requiredText(input.qrPayload, '微信收款码内容', MAX_QR_PAYLOAD_LENGTH),
		qrConfigId: requiredText(input.qrConfigId, '收款码标识', MAX_QR_CONFIG_ID_LENGTH),
		orderTtlMs: integerInRange(input.orderTtlMinutes, '订单有效分钟数', 1, MAX_ORDER_TTL_MINUTES) * MINUTE_MS,
		reviewTtlMs: integerInRange(input.reviewTtlMinutes, '待审核分钟数', 1, MAX_REVIEW_TTL_MINUTES) * MINUTE_MS,
		newOrdersEnabled: input.newOrdersEnabled
	}
}

export async function getAdminSettings(env: WorkerBindings): Promise<AdminSettings> {
	return toAdminSettings(await productConfig(env))
}

export async function saveAdminSettings(env: WorkerBindings, actorId: string, input: AdminSettingsInput) {
	const settings = validate(input)
	const now = Date.now()
	const metadata = JSON.stringify({
		productName: settings.productName,
		payAmountCents: settings.payAmountCents,
		qrConfigId: settings.qrConfigId,
		qrPayloadUpdated: true,
		orderTtlMs: settings.orderTtlMs,
		reviewTtlMs: settings.reviewTtlMs,
		newOrdersEnabled: settings.newOrdersEnabled
	})

	await env.DB.batch([
		env.DB.prepare(
			`INSERT INTO system_settings (
				id, product_name, pay_amount_cents, qr_payload, qr_config_id,
				order_ttl_ms, review_ttl_ms, new_orders_enabled, updated_by, updated_at
			) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				product_name = excluded.product_name,
				pay_amount_cents = excluded.pay_amount_cents,
				qr_payload = excluded.qr_payload,
				qr_config_id = excluded.qr_config_id,
				order_ttl_ms = excluded.order_ttl_ms,
				review_ttl_ms = excluded.review_ttl_ms,
				new_orders_enabled = excluded.new_orders_enabled,
				updated_by = excluded.updated_by,
				updated_at = excluded.updated_at`
		).bind(
			settings.productName,
			settings.payAmountCents,
			settings.qrPayload,
			settings.qrConfigId,
			settings.orderTtlMs,
			settings.reviewTtlMs,
			settings.newOrdersEnabled ? 1 : 0,
			actorId,
			now
		),
		env.DB.prepare(
			`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
			 VALUES (?, 'admin', ?, 'settings.update', NULL, ?, ?)`
		).bind(randomId('aud'), actorId, metadata, now)
	])

	return getAdminSettings(env)
}
