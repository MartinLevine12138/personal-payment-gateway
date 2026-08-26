export const ORDER_STATUSES = [
	'PENDING_PAYMENT',
	'AWAITING_REVIEW',
	'APPROVED',
	'REJECTED',
	'EXPIRED',
	'REVIEW_REQUIRED'
] as const

export type OrderStatus = (typeof ORDER_STATUSES)[number]

export type ApiErrorBody = {
	error: {
		code: string
		message: string
	}
}

export type PublicOrder = {
	publicToken: string
	status: OrderStatus
	productCode: string
	payAmountCents: number
	paymentMemo: string
	expiresAt: number
	createdAt: number
	submittedAt: number | null
	qrPayload: string | null
	reused?: boolean
	rejectReason?: string | null
	accessKeySetupAvailable: boolean
}

export type PublicConfig = {
	productCode: string
	productName: string
	payAmountCents: number
	orderTtlMs: number
	pollIntervalMs: number
	turnstileSiteKey: string | null
	turnstileRequired: boolean
	newOrdersEnabled: boolean
}

export type AdminOrder = {
	id: string
	qqMasked: string
	qq: string
	productCode: string
	payAmountCents: number
	paymentMemo: string
	status: OrderStatus
	createdAt: number
	expiresAt: number
	submittedAt: number | null
	reviewedAt: number | null
	rejectReason: string | null
	qrConfigId: string
}

export type AdminOrderList = {
	items: AdminOrder[]
	nextCursor: string | null
}

export type AdminSettings = {
	productCode: string
	productName: string
	payAmountCents: number
	qrPayload: string
	qrConfigId: string
	orderTtlMinutes: number
	reviewTtlMinutes: number
	newOrdersEnabled: boolean
}

export type AdminSettingsInput = Omit<AdminSettings, 'productCode'>

export type AdminQqBotStatus = {
	configured: boolean
	binding: {
		userOpenidMasked: string
		activePushEnabled: boolean
		boundAt: number
		lastEventAt: number
	} | null
}

export type QqBotBindCode = {
	code: string
	expiresAt: number
}

export type AdminDevice = {
	id: string
	qqMasked: string
	status: string
	createdAt: number
	lastSeenAt: number
	revokedAt: number | null
}
