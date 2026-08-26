import { createMiddleware } from 'hono/factory'

import { BODY_LIMIT_BYTES, productConfig } from '@/lib/config'
import { HttpError } from '@/lib/http'
import type { AppEnv } from '@/types/env'

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function originAllowed(origin: string | undefined, requestUrl: string, allowed: string[]): boolean {
	if (!origin) {
		return false
	}
	if (allowed.includes(origin)) {
		return true
	}
	try {
		const requestOrigin = new URL(requestUrl).origin
		return origin === requestOrigin
	} catch {
		return false
	}
}

export const securityHeaders = createMiddleware<AppEnv>(async (c, next) => {
	await next()
	applyHeaders(c.res.headers, true)
})

export const protectMutations = createMiddleware<AppEnv>(async (c, next) => {
	if (!WRITE_METHODS.has(c.req.method)) {
		await next()
		return
	}

	const lengthHeader = c.req.header('content-length')
	if (lengthHeader) {
		if (!/^\d+$/.test(lengthHeader)) {
			throw new HttpError(400, 'INVALID_LENGTH', '请求长度无效')
		}
		const length = Number(lengthHeader)
		if (!Number.isSafeInteger(length) || length > BODY_LIMIT_BYTES) {
			throw new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求过大')
		}
	}

	const contentType = c.req.header('content-type') ?? ''
	const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase()
	if (mediaType !== 'application/json') {
		throw new HttpError(415, 'UNSUPPORTED_TYPE', '请使用 JSON 提交')
	}

	const allowed = (await productConfig(c.env)).appOrigins
	if (!originAllowed(c.req.header('origin'), c.req.url, allowed)) {
		throw new HttpError(403, 'BAD_ORIGIN', '来源不被允许')
	}

	await next()
})

function applyHeaders(headers: Headers, api: boolean): void {
	headers.set('X-Content-Type-Options', 'nosniff')
	headers.set('Referrer-Policy', 'same-origin')
	headers.set('X-Frame-Options', 'DENY')
	headers.set('Cross-Origin-Opener-Policy', 'same-origin')
	headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
	headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')
	if (api) {
		headers.set('Cache-Control', 'no-store')
		headers.set('Pragma', 'no-cache')
	}
}

export function secureResponse(response: Response, api: boolean): Response {
	const headers = new Headers(response.headers)
	applyHeaders(headers, api)
	const contentType = headers.get('content-type')?.toLowerCase() ?? ''
	if (!api && contentType.includes('text/html')) {
		headers.set(
			'Content-Security-Policy',
			"default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com"
		)
	}
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}
