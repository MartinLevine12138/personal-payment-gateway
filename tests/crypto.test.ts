import { describe, expect, it } from 'vitest'

import { bytesToBase64Url, randomBytes } from '@/lib/bytes'
import { hmacSign, hmacVerify, pbkdf2Hash, signCookie, splitCookie } from '@/lib/crypto'

describe('credential crypto', () => {
	it('derives a stable PBKDF2 hash and rejects a different key', async () => {
		const salt = bytesToBase64Url(randomBytes(16))
		const first = await pbkdf2Hash('correct horse battery staple', salt, 'pepper', 10_000)
		const repeat = await pbkdf2Hash('correct horse battery staple', salt, 'pepper', 10_000)
		const changed = await pbkdf2Hash('different key value', salt, 'pepper', 10_000)

		expect(first).toBe(repeat)
		expect(first).not.toBe(changed)
	})

	it('signs and parses opaque cookie payloads', async () => {
		const payload = JSON.stringify({ v: 1, id: 'opaque' })
		const signature = await hmacSign('cookie-key', payload)
		const cookie = signCookie(payload, signature)
		const parsed = splitCookie(cookie)

		expect(parsed).toEqual({ payload, signature })
		expect(await hmacVerify('cookie-key', parsed?.payload ?? '', parsed?.signature ?? '')).toBe(true)
		expect(await hmacVerify('wrong-key', parsed?.payload ?? '', parsed?.signature ?? '')).toBe(false)
	})
})
