const encoder = new TextEncoder()

export function utf8(input: string): Uint8Array {
	return encoder.encode(input)
}

export function asBufferSource(bytes: Uint8Array): ArrayBuffer {
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

export function bytesToHex(bytes: Uint8Array): string {
	return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = ''
	for (const byte of bytes) {
		binary += String.fromCharCode(byte)
	}
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

export function base64UrlToBytes(value: string): Uint8Array {
	const padded = value.replaceAll('-', '+').replaceAll('_', '/')
	const pad = padded.length % 4 === 0 ? '' : '='.repeat(4 - (padded.length % 4))
	const binary = atob(padded + pad)
	const bytes = new Uint8Array(binary.length)
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i)
	}
	return bytes
}

export function randomBytes(size: number): Uint8Array {
	return crypto.getRandomValues(new Uint8Array(size))
}

export function randomId(prefix: string, size = 16): string {
	return `${prefix}_${bytesToHex(randomBytes(size))}`
}

export function randomToken(size = 32): string {
	return bytesToBase64Url(randomBytes(size))
}
