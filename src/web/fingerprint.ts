export function browserFingerprint(): string {
	if (typeof window === 'undefined') {
		return 'server'
	}
	const userAgent = navigator.userAgent.slice(0, 320)
	const userAgentData = navigator as Navigator & { userAgentData?: { platform?: string } }
	const platform = userAgentData.userAgentData?.platform || navigator.platform || 'unknown'
	const language = navigator.language || 'unknown'
	const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown'
	return `${userAgent}|${platform}|${language}|${timezone}`
}
