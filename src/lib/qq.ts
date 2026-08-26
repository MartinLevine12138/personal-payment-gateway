const QQ_PATTERN = /^[1-9][0-9]{4,11}$/

export function isValidQq(value: string): boolean {
	return QQ_PATTERN.test(value)
}

export function maskQq(qq: string): string {
	if (qq.length <= 6) {
		return `${qq.slice(0, 2)}****`
	}
	return `${qq.slice(0, 3)}****${qq.slice(-3)}`
}
