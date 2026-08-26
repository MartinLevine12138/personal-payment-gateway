export function parseCents(value: string | number | undefined, fallback: number): number {
	const amount = typeof value === 'number' ? value : Number.parseInt(value ?? '', 10)
	if (!Number.isFinite(amount) || amount <= 0) {
		return fallback
	}
	return Math.trunc(amount)
}

export function formatCnyFromCents(cents: number): string {
	const negative = cents < 0
	const abs = Math.abs(Math.trunc(cents))
	const yuan = Math.floor(abs / 100)
	const fen = String(abs % 100).padStart(2, '0')
	return `${negative ? '-' : ''}¥${yuan}.${fen}`
}
