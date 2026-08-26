import type { Context } from 'hono'
import { setCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'

import { BUYER_SESSION_TTL_MS, DEVICE_COOKIE_TTL_MS } from '@/lib/config'
import { hmacSign, hmacVerify, signCookie, splitCookie } from '@/lib/crypto'
import { HttpError } from '@/lib/http'
import type { AppEnv, WorkerBindings } from '@/types/env'

const DEVICE_COOKIE = '__Host-device'
const SESSION_COOKIE = '__Host-session'
const TOKEN = /^[A-Za-z0-9_-]{43}$/

type CookiePayload = {
	v: 1
	id: string
	exp: number
}

export type BuyerPrincipal = {
	qq: string
	sessionHash: string
}

export type BuyerLoginTokens = {
	deviceToken: string
	sessionToken: string
}

function cookieValue(request: Request, name: string): string | null {
	const values = request.headers.get('cookie')?.split(';') ?? []
	for (const value of values) {
		const [key, ...rest] = value.trim().split('=')
		if (key === name) {
			return rest.join('=') || null
		}
	}
	return null
}

async function signedPayload(raw: string | null, env: WorkerBindings): Promise<CookiePayload | null> {
	if (!raw || raw.length > 4_096) {
		return null
	}
	const parts = splitCookie(raw)
	if (!parts || !(await hmacVerify(env.COOKIE_SIGNING_KEY, parts.payload, parts.signature))) {
		return null
	}
	try {
		const payload = JSON.parse(parts.payload) as CookiePayload
		if (
			payload.v !== 1 ||
			typeof payload.id !== 'string' ||
			!TOKEN.test(payload.id) ||
			typeof payload.exp !== 'number' ||
			!Number.isSafeInteger(payload.exp) ||
			payload.exp < Date.now()
		) {
			return null
		}
		return payload
	} catch {
		return null
	}
}

export async function readBuyerDeviceToken(request: Request, env: WorkerBindings): Promise<string | null> {
	return (await signedPayload(cookieValue(request, DEVICE_COOKIE), env))?.id ?? null
}

export async function authorizeBuyer(request: Request, env: WorkerBindings): Promise<BuyerPrincipal> {
	const [device, session] = await Promise.all([
		signedPayload(cookieValue(request, DEVICE_COOKIE), env),
		signedPayload(cookieValue(request, SESSION_COOKIE), env)
	])
	if (!device || !session) {
		throw new HttpError(401, 'UNAUTHENTICATED', '请先登录')
	}
	const [deviceHash, sessionHash] = await Promise.all([
		hmacSign(env.DEVICE_PEPPER, device.id),
		hmacSign(env.SESSION_PEPPER, session.id)
	])
	const now = Date.now()
	const active = await env.DB.prepare(
		`SELECT sessions.qq, sessions.session_id_hash
     FROM sessions
     JOIN devices ON devices.id = sessions.device_id
     JOIN credentials ON credentials.qq = sessions.qq
     JOIN entitlements ON entitlements.qq = sessions.qq AND entitlements.status = 'ACTIVE'
     JOIN system_state ON system_state.id = 1
     WHERE sessions.session_id_hash = ?
       AND devices.device_id_hash = ?
       AND sessions.revoked_at IS NULL
       AND sessions.expires_at >= ?
       AND devices.status = 'ACTIVE'
       AND credentials.version = sessions.version
       AND sessions.epoch = system_state.buyer_session_epoch
       AND (entitlements.ends_at IS NULL OR entitlements.ends_at >= ?)
     LIMIT 1`
	)
		.bind(sessionHash, deviceHash, now, now)
		.first<{ qq: string; session_id_hash: string }>()
	if (!active) {
		throw new HttpError(401, 'UNAUTHENTICATED', '登录已失效，请重新登录')
	}
	return { qq: active.qq, sessionHash: active.session_id_hash }
}

export const requireBuyer = createMiddleware<AppEnv>(async (c, next) => {
	const principal = await authorizeBuyer(c.req.raw, c.env)
	c.set('buyerQq', principal.qq)
	c.set('buyerSessionHash', principal.sessionHash)
	await next()
})

async function writeCookie(c: Context<AppEnv>, name: string, id: string, ttl: number): Promise<void> {
	const payload: CookiePayload = { v: 1, id, exp: Date.now() + ttl }
	const encoded = JSON.stringify(payload)
	const signature = await hmacSign(c.env.COOKIE_SIGNING_KEY, encoded)
	setCookie(c, name, signCookie(encoded, signature), {
		httpOnly: true,
		secure: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: Math.floor(ttl / 1_000)
	})
}

export async function writeBuyerLogin(c: Context<AppEnv>, tokens: BuyerLoginTokens): Promise<void> {
	await writeCookie(c, DEVICE_COOKIE, tokens.deviceToken, DEVICE_COOKIE_TTL_MS)
	await writeCookie(c, SESSION_COOKIE, tokens.sessionToken, BUYER_SESSION_TTL_MS)
}

export function clearBuyerSession(c: Context<AppEnv>): void {
	for (const name of [SESSION_COOKIE, DEVICE_COOKIE]) {
		setCookie(c, name, '', { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: 0 })
	}
}
