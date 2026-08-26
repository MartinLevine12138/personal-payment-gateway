import { describe, expect, it } from 'vitest'

import { validateAccessKey } from '@/domain/buyer-auth'
import { authenticateAdministrator, validateAdminUsername, validatePassword } from '@/domain/initialization'
import { bytesToBase64Url, randomBytes } from '@/lib/bytes'
import { pbkdf2Hash } from '@/lib/crypto'
import { HttpError } from '@/lib/http'
import type { WorkerBindings } from '@/types/env'

async function administratorEnvironment(password: string): Promise<WorkerBindings> {
	const salt = bytesToBase64Url(randomBytes(16))
	const hash = await pbkdf2Hash(password, salt, 'test-pepper', 10_000)
	return {
		ACCESS_KEY_PEPPER: 'test-pepper',
		PBKDF2_ITERATIONS: '10000',
		DB: {
			prepare: () => ({
				bind: () => ({
					first: async () => ({ id: 'usr_0123456789abcdef0123456789abcdef', password_salt: salt, password_hash: hash })
				})
			})
		}
	} as unknown as WorkerBindings
}

describe('identity validation', () => {
	it('accepts an administrator username with the documented character set', () => {
		expect(validateAdminUsername('ops_admin-1')).toBe('ops_admin-1')
	})

	it('rejects unsafe administrator usernames and short secrets', () => {
		expect(() => validateAdminUsername('admin name')).toThrow(HttpError)
		expect(() => validatePassword('too-short')).toThrow(HttpError)
		expect(() => validateAccessKey('short')).toThrow(HttpError)
	})

	it('verifies administrator credentials without creating a browser session', async () => {
		const environment = await administratorEnvironment('correct-admin-password')
		await expect(authenticateAdministrator(environment, 'ops_admin', 'correct-admin-password')).resolves.toBe(
			'usr_0123456789abcdef0123456789abcdef'
		)
		await expect(authenticateAdministrator(environment, 'ops_admin', 'wrong-admin-password')).rejects.toMatchObject({
			code: 'ADMIN_APP_INVALID_CREDENTIALS'
		})
	})
})
