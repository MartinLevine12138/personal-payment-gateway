import { randomBytes } from '@/lib/bytes'

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function generatePaymentMemo(): string {
	const bytes = randomBytes(6)
	const body = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('')
	return `BL-${body}`
}
