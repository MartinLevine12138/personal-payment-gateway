export type WorkerBindings = {
	DB: D1Database
	RATE_LIMIT: KVNamespace
	ASSETS?: Fetcher
	COOKIE_SIGNING_KEY: string
	DEVICE_PEPPER: string
	SESSION_PEPPER: string
	FINGERPRINT_PEPPER: string
	ACCESS_KEY_PEPPER: string
	TURNSTILE_SECRET: string
	TURNSTILE_SITE_KEY: string
	WECHAT_QR_PAYLOAD: string
	WECHAT_QR_CONFIG_ID: string
	APP_ORIGIN: string
	APP_PUBLIC_ORIGIN: string
	INITIALIZATION_SECRET: string
	PBKDF2_ITERATIONS: string
	MAX_ACTIVE_DEVICES: string
	CAPACITY_MODE: string
	PRODUCT_CODE: string
	PRODUCT_NAME: string
	PAY_AMOUNT_CENTS: string
	ORDER_TTL_MS: string
	REVIEW_TTL_MS: string
	NEW_ORDERS_ENABLED: string
	QQ_BOT_APP_ID: string
	QQ_BOT_CLIENT_SECRET: string
	QQ_BOT_WEBHOOK_SECRET: string
}

export type AppEnv = {
	Bindings: WorkerBindings
	Variables: {
		adminId?: string
		adminSessionHash?: string
		buyerQq?: string
		buyerSessionHash?: string
	}
}
