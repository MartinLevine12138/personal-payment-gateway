import type { Context } from 'hono'
import { setCookie } from 'hono/cookie'
import { createMiddleware } from 'hono/factory'

import { randomToken } from '@/lib/bytes'
import { ADMIN_SESSION_TTL_MS } from '@/lib/config'
import { hmacSign, hmacVerify, signCookie, splitCookie } from '@/lib/crypto'
import { HttpError } from '@/lib/http'
import type { AppEnv, WorkerBindings } from '@/types/env'

const ADMIN_COOKIE = '__Host-admin-session'

type AdminPayload = {
	v: 3
	sub: string
	role: 'ADMIN'
	sid: string
	exp: number
}

export type AdminPrincipal = {
	adminId: string
	sessionHash: string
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

export async function writeAdminSession(c: Context<AppEnv>, adminId: string) {
	const [user, state] = await Promise.all([
		c.env.DB.prepare(`SELECT id FROM users WHERE id = ? AND role = 'ADMIN' AND status = 'ACTIVE'`)
			.bind(adminId)
			.first(),
		c.env.DB.prepare('SELECT admin_session_epoch FROM system_state WHERE id = 1').first<{
			admin_session_epoch: number
		}>()
	])
	if (!user || !state) {
		throw new HttpError(401, 'UNAUTHENTICATED', '管理员账户已失效')
	}
	const sessionId = randomToken(32)
	const sessionIdHash = await hmacSign(c.env.SESSION_PEPPER, sessionId)
	const now = Date.now()
	const payload: AdminPayload = {
		v: 3,
		sub: adminId,
		role: 'ADMIN',
		sid: sessionId,
		exp: now + ADMIN_SESSION_TTL_MS
	}
	await c.env.DB.prepare(
		`INSERT INTO admin_sessions (session_id_hash, admin_id, expires_at, created_at, epoch)
     VALUES (?, ?, ?, ?, ?)`
	)
		.bind(sessionIdHash, adminId, payload.exp, now, state.admin_session_epoch)
		.run()
	const encoded = JSON.stringify(payload)
	const signature = await hmacSign(c.env.COOKIE_SIGNING_KEY, encoded)
	setCookie(c, ADMIN_COOKIE, signCookie(encoded, signature), {
		httpOnly: true,
		secure: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: Math.floor(ADMIN_SESSION_TTL_MS / 1000)
	})
}

export function clearAdminSession(c: Context<AppEnv>) {
	setCookie(c, ADMIN_COOKIE, '', {
		httpOnly: true,
		secure: true,
		sameSite: 'Lax',
		path: '/',
		maxAge: 0
	})
}

export async function revokeAdminSession(c: Context<AppEnv>) {
	const sessionIdHash = c.get('adminSessionHash')
	if (!sessionIdHash) {
		return
	}
	await c.env.DB.prepare(
		`UPDATE admin_sessions SET revoked_at = ?
     WHERE session_id_hash = ? AND revoked_at IS NULL`
	)
		.bind(Date.now(), sessionIdHash)
		.run()
}

export async function authorizeAdmin(request: Request, env: WorkerBindings): Promise<AdminPrincipal> {
	const raw = cookieValue(request, ADMIN_COOKIE)
	if (!raw || raw.length > 4_096) {
		throw new HttpError(401, 'UNAUTHENTICATED', '请先登录管理员')
	}
	const parts = splitCookie(raw)
	if (!parts) {
		throw new HttpError(401, 'UNAUTHENTICATED', '请先登录管理员')
	}
	const ok = await hmacVerify(env.COOKIE_SIGNING_KEY, parts.payload, parts.signature)
	if (!ok) {
		throw new HttpError(401, 'UNAUTHENTICATED', '请先登录管理员')
	}
	let payload: AdminPayload
	try {
		payload = JSON.parse(parts.payload) as AdminPayload
	} catch {
		throw new HttpError(401, 'UNAUTHENTICATED', '请先登录管理员')
	}
	if (
		payload.v !== 3 ||
		typeof payload.exp !== 'number' ||
		!Number.isSafeInteger(payload.exp) ||
		payload.exp < Date.now() ||
		payload.role !== 'ADMIN' ||
		!/^usr_[a-f0-9]{32}$/.test(payload.sub) ||
		typeof payload.sid !== 'string' ||
		!/^[A-Za-z0-9_-]{43}$/.test(payload.sid)
	) {
		throw new HttpError(401, 'UNAUTHENTICATED', '请先登录管理员')
	}
	const sessionIdHash = await hmacSign(env.SESSION_PEPPER, payload.sid)
	const session = await env.DB.prepare(
		`SELECT admin_sessions.session_id_hash FROM admin_sessions
     JOIN users ON users.id = admin_sessions.admin_id
     JOIN system_state ON system_state.id = 1
     WHERE admin_sessions.session_id_hash = ? AND admin_sessions.admin_id = ?
       AND admin_sessions.expires_at >= ? AND admin_sessions.revoked_at IS NULL
       AND admin_sessions.epoch = system_state.admin_session_epoch
       AND users.role = 'ADMIN' AND users.status = 'ACTIVE'`
	)
		.bind(sessionIdHash, payload.sub, Date.now())
		.first()
	if (!session) {
		throw new HttpError(401, 'UNAUTHENTICATED', '请先登录管理员')
	}
	return { adminId: payload.sub, sessionHash: sessionIdHash }
}

export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
	const principal = await authorizeAdmin(c.req.raw, c.env)
	c.set('adminId', principal.adminId)
	c.set('adminSessionHash', principal.sessionHash)
	await next()
})
