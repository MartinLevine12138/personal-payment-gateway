import { asBufferSource, base64UrlToBytes, bytesToBase64Url, bytesToHex, utf8 } from '@/lib/bytes'

async function sha256(data: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest('SHA-256', asBufferSource(data)))
}

export async function sha256Hex(value: string): Promise<string> {
	return bytesToHex(await sha256(utf8(value)))
}

export async function hmacSign(secret: string, payload: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		'raw',
		asBufferSource(utf8(secret)),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	)
	const signature = await crypto.subtle.sign('HMAC', key, asBufferSource(utf8(payload)))
	return bytesToBase64Url(new Uint8Array(signature))
}

export async function hmacVerify(secret: string, payload: string, signature: string): Promise<boolean> {
	const expected = await hmacSign(secret, payload)
	return secretEqual(expected, signature)
}

export async function secretEqual(left: string, right: string): Promise<boolean> {
	const [leftHash, rightHash] = await Promise.all([sha256(utf8(left)), sha256(utf8(right))])
	let diff = 0
	for (let i = 0; i < leftHash.length; i += 1) {
		diff |= leftHash[i] ^ rightHash[i]
	}
	return diff === 0
}

export async function pbkdf2Hash(secret: string, salt: string, pepper: string, iterations: number): Promise<string> {
	const key = await crypto.subtle.importKey('raw', asBufferSource(utf8(`${pepper}:${secret}`)), 'PBKDF2', false, [
		'deriveBits'
	])
	const bits = await crypto.subtle.deriveBits(
		{ name: 'PBKDF2', hash: 'SHA-256', salt: asBufferSource(base64UrlToBytes(salt)), iterations },
		key,
		256
	)
	return bytesToBase64Url(new Uint8Array(bits))
}

async function aesKey(secret: string): Promise<CryptoKey> {
	const raw = await sha256(utf8(secret))
	return crypto.subtle.importKey('raw', asBufferSource(raw), 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function wrapSecret(secret: string, plaintext: string): Promise<string> {
	const key = await aesKey(secret)
	const iv = crypto.getRandomValues(new Uint8Array(12))
	const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, asBufferSource(utf8(plaintext)))
	return `${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(cipher))}`
}

export async function unwrapSecret(secret: string, wrapped: string): Promise<string | null> {
	const [ivPart, dataPart] = wrapped.split('.')
	if (!ivPart || !dataPart) {
		return null
	}
	try {
		const key = await aesKey(secret)
		const iv = base64UrlToBytes(ivPart)
		const data = base64UrlToBytes(dataPart)
		const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: asBufferSource(iv) }, key, asBufferSource(data))
		return new TextDecoder().decode(plain)
	} catch {
		return null
	}
}

export function signCookie(payload: string, signature: string): string {
	return `${bytesToBase64Url(utf8(payload))}.${signature}`
}

export function splitCookie(value: string): { payload: string; signature: string } | null {
	const dot = value.lastIndexOf('.')
	if (dot <= 0) {
		return null
	}
	try {
		const payload = new TextDecoder().decode(base64UrlToBytes(value.slice(0, dot)))
		return { payload, signature: value.slice(dot + 1) }
	} catch {
		return null
	}
}
