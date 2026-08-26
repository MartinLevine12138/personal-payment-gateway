import { bytesToBase64Url, randomBytes, randomId, randomToken } from '@/lib/bytes'
import { BUYER_SESSION_TTL_MS, maxActiveDevices, pbkdf2Iterations } from '@/lib/config'
import { hmacSign, pbkdf2Hash, secretEqual, sha256Hex } from '@/lib/crypto'
import { HttpError } from '@/lib/http'
import { isValidQq } from '@/lib/qq'
import type { BuyerLoginTokens } from '@/middleware/buyer-session'
import type { WorkerBindings } from '@/types/env'

const PUBLIC_TOKEN = /^[A-Za-z0-9_-]{43}$/

type CredentialRow = {
	salt: string
	access_key_hash: string
	version: number
}

type DeviceRow = {
	id: string
	fingerprint_hash: string
}

export type BuyerLoginInput = {
	qq: string
	accessKey: string
	fingerprint: string
	existingDeviceToken: string | null
}

export function validateAccessKey(value: string): string {
	if (value.length < 12 || value.length > 128) {
		throw new HttpError(400, 'VALIDATION', '访问密钥应为 12 到 128 个字符')
	}
	return value
}

function validateFingerprint(value: string): string {
	if (!value || value.length > 1_000) {
		throw new HttpError(400, 'VALIDATION', '设备指纹格式不正确')
	}
	return value
}

export async function setAccessKey(env: WorkerBindings, publicToken: string, accessKey: string): Promise<void> {
	if (!PUBLIC_TOKEN.test(publicToken)) {
		throw new HttpError(404, 'NOT_FOUND', '订单不存在')
	}
	const key = validateAccessKey(accessKey)
	const tokenHash = await sha256Hex(publicToken)
	const order = await env.DB.prepare(
		`SELECT id, qq, access_setup_token_hash
     FROM orders WHERE public_token_hash = ? AND status = 'APPROVED'`
	)
		.bind(tokenHash)
		.first<{ id: string; qq: string; access_setup_token_hash: string | null }>()
	if (!order || order.access_setup_token_hash !== tokenHash) {
		throw new HttpError(409, 'ACCESS_KEY_UNAVAILABLE', '访问密钥设置链接已失效')
	}

	const now = Date.now()
	const actionId = randomId('aks')
	const salt = bytesToBase64Url(randomBytes(16))
	const hash = await pbkdf2Hash(key, salt, env.ACCESS_KEY_PEPPER, pbkdf2Iterations(env))
	const result = await env.DB.batch([
		env.DB.prepare(
			`UPDATE orders
       SET access_setup_token_hash = NULL, access_key_setup_action_id = ?
       WHERE id = ? AND access_setup_token_hash = ? AND status = 'APPROVED'`
		).bind(actionId, order.id, tokenHash),
		env.DB.prepare(
			`INSERT OR IGNORE INTO users (
         id, qq, username, role, password_salt, password_hash, password_version, status, created_at, updated_at
       ) VALUES (?, ?, NULL, 'USER', NULL, NULL, 1, 'ACTIVE', ?, ?)`
		).bind(randomId('usr'), order.qq, now, now),
		env.DB.prepare(
			`INSERT INTO credentials (qq, salt, access_key_hash, version, created_at, updated_at)
       SELECT ?, ?, ?, 1, ?, ? FROM orders WHERE id = ? AND access_key_setup_action_id = ?
       ON CONFLICT(qq) DO UPDATE SET
         salt = excluded.salt,
         access_key_hash = excluded.access_key_hash,
         version = credentials.version + 1,
         updated_at = excluded.updated_at`
		).bind(order.qq, salt, hash, now, now, order.id, actionId),
		env.DB.prepare(
			`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
       SELECT ?, 'buyer', ?, 'access_key.set', ?, '{}', ?
       FROM orders WHERE id = ? AND access_key_setup_action_id = ?`
		).bind(randomId('aud'), order.qq, order.id, now, order.id, actionId)
	])
	if ((result[0]?.meta.changes ?? 0) !== 1) {
		throw new HttpError(409, 'ACCESS_KEY_UNAVAILABLE', '访问密钥设置链接已失效')
	}
}

export async function loginBuyer(env: WorkerBindings, input: BuyerLoginInput): Promise<BuyerLoginTokens> {
	const qq = input.qq.trim()
	if (!isValidQq(qq)) {
		throw new HttpError(400, 'VALIDATION', '请输入 5 到 12 位 QQ 号')
	}
	const accessKey = validateAccessKey(input.accessKey)
	const fingerprint = validateFingerprint(input.fingerprint)
	const credential = await env.DB.prepare(
		`SELECT credentials.salt, credentials.access_key_hash, credentials.version
     FROM credentials JOIN users ON users.qq = credentials.qq
     WHERE credentials.qq = ? AND users.role = 'USER' AND users.status = 'ACTIVE'`
	)
		.bind(qq)
		.first<CredentialRow>()
	if (!credential) {
		throw new HttpError(401, 'INVALID_CREDENTIALS', 'QQ 或访问密钥不正确')
	}
	const candidate = await pbkdf2Hash(accessKey, credential.salt, env.ACCESS_KEY_PEPPER, pbkdf2Iterations(env))
	if (!(await secretEqual(candidate, credential.access_key_hash))) {
		throw new HttpError(401, 'INVALID_CREDENTIALS', 'QQ 或访问密钥不正确')
	}
	const entitlement = await env.DB.prepare(
		`SELECT id FROM entitlements
     WHERE qq = ? AND status = 'ACTIVE' AND (ends_at IS NULL OR ends_at >= ?)
     LIMIT 1`
	)
		.bind(qq, Date.now())
		.first()
	if (!entitlement) {
		throw new HttpError(401, 'INVALID_CREDENTIALS', 'QQ 或访问密钥不正确')
	}

	const now = Date.now()
	const fingerprintHash = await hmacSign(env.FINGERPRINT_PEPPER, fingerprint)
	let deviceId: string | null = null
	let deviceToken = input.existingDeviceToken
	if (deviceToken) {
		const deviceHash = await hmacSign(env.DEVICE_PEPPER, deviceToken)
		const existing = await env.DB.prepare(
			`SELECT id, fingerprint_hash FROM devices
       WHERE device_id_hash = ? AND qq = ? AND status = 'ACTIVE'`
		)
			.bind(deviceHash, qq)
			.first<DeviceRow>()
		if (existing) {
			deviceId = existing.id
			await env.DB.prepare('UPDATE devices SET fingerprint_hash = ?, last_seen_at = ? WHERE id = ?')
				.bind(fingerprintHash, now, deviceId)
				.run()
		}
	}

	if (!deviceId) {
		deviceToken = randomToken(32)
		const deviceHash = await hmacSign(env.DEVICE_PEPPER, deviceToken)
		deviceId = randomId('dev')
		const inserted = await env.DB.prepare(
			`INSERT INTO devices (id, qq, device_id_hash, fingerprint_hash, status, created_at, last_seen_at, revoked_at)
       SELECT ?, ?, ?, ?, 'ACTIVE', ?, ?, NULL
       WHERE (SELECT COUNT(*) FROM devices WHERE qq = ? AND status = 'ACTIVE') < ?`
		)
			.bind(deviceId, qq, deviceHash, fingerprintHash, now, now, qq, maxActiveDevices(env))
			.run()
		if ((inserted.meta.changes ?? 0) !== 1) {
			throw new HttpError(409, 'DEVICE_LIMIT', '已达到设备上限，请先在管理员后台撤销旧设备')
		}
		await env.DB.prepare(
			`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
       VALUES (?, 'buyer', ?, 'device.bind', NULL, '{}', ?)`
		)
			.bind(randomId('aud'), qq, now)
			.run()
	}

	const state = await env.DB.prepare('SELECT buyer_session_epoch FROM system_state WHERE id = 1').first<{
		buyer_session_epoch: number
	}>()
	if (!state) {
		throw new HttpError(503, 'MISCONFIG', '系统尚未初始化')
	}
	const sessionToken = randomToken(32)
	await env.DB.prepare(
		`INSERT INTO sessions (id, session_id_hash, device_id, qq, version, expires_at, created_at, revoked_at, epoch)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
	)
		.bind(
			randomId('ses'),
			await hmacSign(env.SESSION_PEPPER, sessionToken),
			deviceId,
			qq,
			credential.version,
			now + BUYER_SESSION_TTL_MS,
			now,
			state.buyer_session_epoch
		)
		.run()
	if (!deviceToken) {
		throw new HttpError(500, 'INTERNAL', '设备会话创建失败')
	}
	return { deviceToken, sessionToken }
}

export async function currentEntitlements(env: WorkerBindings, qq: string) {
	const result = await env.DB.prepare(
		`SELECT product_code, status, starts_at, ends_at
     FROM entitlements WHERE qq = ? AND status = 'ACTIVE' AND (ends_at IS NULL OR ends_at >= ?)
     ORDER BY starts_at DESC`
	)
		.bind(qq, Date.now())
		.all<{ product_code: string; status: string; starts_at: number; ends_at: number | null }>()
	return (result.results ?? []).map((entitlement) => ({
		productCode: entitlement.product_code,
		status: entitlement.status,
		startsAt: entitlement.starts_at,
		endsAt: entitlement.ends_at
	}))
}

export async function revokeBuyerSession(env: WorkerBindings, sessionHash: string): Promise<void> {
	await env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE session_id_hash = ? AND revoked_at IS NULL')
		.bind(Date.now(), sessionHash)
		.run()
}
