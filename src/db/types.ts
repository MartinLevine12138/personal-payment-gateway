import type { OrderStatus } from '@/types/api'

export type OrderRow = {
	id: string
	public_token_hash: string
	public_token_wrapped: string
	access_setup_token_hash: string | null
	qq: string
	product_code: string
	pay_amount_cents: number
	payment_memo: string
	qr_config_id: string
	qr_payload_snapshot: string
	status: OrderStatus
	expires_at: number
	submitted_at: number | null
	reviewed_at: number | null
	reviewed_by: string | null
	review_action_id: string | null
	reject_reason: string | null
	created_at: number
}

export type EntitlementRow = {
	id: string
	qq: string
	product_code: string
	order_id: string
	status: string
	starts_at: number
	ends_at: number | null
	created_at: number
}

export type SystemSettingsRow = {
	id: number
	product_name: string
	pay_amount_cents: number
	qr_payload: string
	qr_config_id: string
	order_ttl_ms: number
	review_ttl_ms: number
	new_orders_enabled: number
	updated_by: string
	updated_at: number
}
