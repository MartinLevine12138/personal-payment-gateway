import { bytesToBase64Url, randomBytes, randomId } from '@/lib/bytes'
import { pbkdf2Iterations } from '@/lib/config'
import { pbkdf2Hash, secretEqual } from '@/lib/crypto'
import { HttpError } from '@/lib/http'
import type { WorkerBindings } from '@/types/env'

const USERNAME = /^[A-Za-z0-9_.-]{3,40}$/

export type InitializationStatus = {
	initialized: boolean
}

export type InitialAdminInput = {
	username: string
	password: string
	initializationSecret: string
}

type AdministratorCredentialRow = {
	id: string
	password_salt: string
	password_hash: string
}

const PLACEHOLDER_PASSWORD_SALT = 'AAAAAAAAAAAAAAAAAAAAAA'
const PLACEHOLDER_PASSWORD_HASH = 'invalid-admin-password-hash'

export function validateAdminUsername(value: string): string {
	const username = value.trim()
	if (!USERNAME.test(username)) {
		throw new HttpError(400, 'VALIDATION', '管理员用户名应为 3 到 40 位字母、数字、点、下划线或连字符')
	}
	return username
}

export function validatePassword(value: string, label = '密码'): string {
	if (value.length < 12 || value.length > 128) {
		throw new HttpError(400, 'VALIDATION', `${label}应为 12 到 128 个字符`)
	}
	return value
}

/** Verifies a native App enrollment without creating a browser session. */
export async function authenticateAdministrator(
	env: WorkerBindings,
	usernameValue: string,
	passwordValue: string
): Promise<string> {
	const username = validateAdminUsername(usernameValue)
	const password = validatePassword(passwordValue, '管理员密码')
	const administrator = await env.DB.prepare(
		`SELECT id, password_salt, password_hash
     FROM users
     WHERE username = ? AND role = 'ADMIN' AND status = 'ACTIVE'`
	)
		.bind(username)
		.first<AdministratorCredentialRow>()
	const candidate = await pbkdf2Hash(
		password,
		administrator?.password_salt ?? PLACEHOLDER_PASSWORD_SALT,
		env.ACCESS_KEY_PEPPER,
		pbkdf2Iterations(env)
	)
	const valid = await secretEqual(candidate, administrator?.password_hash ?? PLACEHOLDER_PASSWORD_HASH)
	if (!administrator || !valid) {
		throw new HttpError(401, 'ADMIN_APP_INVALID_CREDENTIALS', '管理员账号或密码不正确')
	}
	return administrator.id
}

export async function getInitializationStatus(env: WorkerBindings): Promise<InitializationStatus> {
	const state = await env.DB.prepare('SELECT admin_user_id FROM system_state WHERE id = 1').first<{
		admin_user_id: string | null
	}>()
	return { initialized: Boolean(state?.admin_user_id) }
}

export async function initializeAdministrator(
	env: WorkerBindings,
	input: InitialAdminInput
): Promise<{ adminId: string }> {
	const configuredSecret = env.INITIALIZATION_SECRET?.trim()
	if (!configuredSecret || !(await secretEqual(input.initializationSecret, configuredSecret))) {
		throw new HttpError(403, 'INITIALIZATION_FORBIDDEN', '初始化密钥不正确')
	}

	const username = validateAdminUsername(input.username)
	const password = validatePassword(input.password, '管理员密码')
	const now = Date.now()
	const adminId = randomId('usr')
	const salt = bytesToBase64Url(randomBytes(16))
	const passwordHash = await pbkdf2Hash(password, salt, env.ACCESS_KEY_PEPPER, pbkdf2Iterations(env))

	try {
		const result = await env.DB.batch([
			env.DB.prepare(
				`INSERT INTO users (
             id, qq, username, role, password_salt, password_hash, password_version, status, created_at, updated_at
           )
           SELECT ?, NULL, ?, 'ADMIN', ?, ?, 1, 'ACTIVE', ?, ?
           WHERE (SELECT admin_user_id FROM system_state WHERE id = 1) IS NULL`
			).bind(adminId, username, salt, passwordHash, now, now),
			env.DB.prepare(
				`UPDATE system_state
           SET admin_user_id = ?, initialized_at = ?
           WHERE id = 1 AND admin_user_id IS NULL
             AND EXISTS (SELECT 1 FROM users WHERE id = ? AND role = 'ADMIN')`
			).bind(adminId, now, adminId),
			env.DB.prepare(
				`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
           SELECT ?, 'system', ?, 'system.initialize_admin', NULL, ?, ?
           WHERE EXISTS (SELECT 1 FROM system_state WHERE id = 1 AND admin_user_id = ?)`
			).bind(randomId('aud'), adminId, JSON.stringify({ username }), now, adminId)
		])
		if ((result[1]?.meta.changes ?? 0) !== 1) {
			throw new HttpError(409, 'ALREADY_INITIALIZED', '系统已经完成初始化')
		}
	} catch (error) {
		if (error instanceof HttpError) {
			throw error
		}
		const message = error instanceof Error ? error.message.toUpperCase() : ''
		if (message.includes('UNIQUE')) {
			throw new HttpError(409, 'USERNAME_TAKEN', '管理员用户名已存在')
		}
		throw error
	}

	return { adminId }
}
