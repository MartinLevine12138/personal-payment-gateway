export function tokenFromPath(prefix: string, pathname: string): string | null {
	const parts = pathname.split('/').filter(Boolean)
	if (parts[0] === prefix && parts[1] && !parts[2]) {
		return decodeURIComponent(parts[1])
	}
	return null
}
