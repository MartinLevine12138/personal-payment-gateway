import type { PublicConfig, PublicOrder } from '@/types/api'

const MOCK_ORDER_KEY = 'payment-preview-order'

function token(): string {
	return 'preview_mock_order_token_000000000000000000'
}

function mockConfig(): PublicConfig {
	return {
		productCode: 'bootloader-unlock-preview',
		productName: '预览环境演示授权',
		payAmountCents: 3990,
		orderTtlMs: 15 * 60 * 1_000,
		pollIntervalMs: 15_000,
		turnstileSiteKey: null,
		turnstileRequired: false,
		newOrdersEnabled: true
	}
}

function readOrder(): PublicOrder | null {
	try {
		const raw = window.sessionStorage.getItem(MOCK_ORDER_KEY)
		return raw ? (JSON.parse(raw) as PublicOrder) : null
	} catch {
		return null
	}
}

function writeOrder(order: PublicOrder): void {
	window.sessionStorage.setItem(MOCK_ORDER_KEY, JSON.stringify(order))
}

function mockOrder(): PublicOrder {
	const now = Date.now()
	return {
		publicToken: token(),
		status: 'PENDING_PAYMENT',
		productCode: mockConfig().productCode,
		payAmountCents: mockConfig().payAmountCents,
		paymentMemo: 'PREVIEW-ONLY',
		expiresAt: now + mockConfig().orderTtlMs,
		createdAt: now,
		submittedAt: null,
		qrPayload: 'https://preview.invalid/no-payment',
		rejectReason: null,
		accessKeySetupAvailable: false,
		reused: false
	}
}

function body(init: RequestInit): Record<string, unknown> {
	if (!init.body || typeof init.body !== 'string') {
		return {}
	}
	try {
		return JSON.parse(init.body) as Record<string, unknown>
	} catch {
		return {}
	}
}

export async function mockApi<T>(path: string, init: RequestInit): Promise<T> {
	if (path === '/api/config') {
		return mockConfig() as T
	}
	if (path === '/api/initialization/status') {
		return { initialized: true } as T
	}
	if (path === '/api/orders' && init.method === 'POST') {
		const order = mockOrder()
		writeOrder(order)
		return order as T
	}
	if (/^\/api\/orders\/[^/]+$/.test(path)) {
		const order = readOrder()
		if (!order) {
			throw new Error('预览订单不存在')
		}
		return order as T
	}
	if (/^\/api\/orders\/[^/]+\/paid$/.test(path) && init.method === 'POST') {
		const order = readOrder()
		if (!order) {
			throw new Error('预览订单不存在')
		}
		const next: PublicOrder = { ...order, status: 'AWAITING_REVIEW', submittedAt: Date.now(), qrPayload: null }
		writeOrder(next)
		return next as T
	}
	if (path === '/api/auth/login' && init.method === 'POST') {
		const qq = typeof body(init).qq === 'string' ? (body(init).qq as string) : '10000'
		return { ok: true, qq } as T
	}
	if (path === '/api/auth/logout' || path === '/api/auth/set-access-key') {
		return { ok: true } as T
	}
	if (path === '/api/entitlements/me') {
		return {
			qq: '10000',
			entitlements: [{ productCode: mockConfig().productCode, status: 'ACTIVE', startsAt: Date.now(), endsAt: null }]
		} as T
	}
	throw new Error('预览环境未提供此接口')
}
