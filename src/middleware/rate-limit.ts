import { RATE_WINDOW_SECONDS } from '@/lib/config'
import { HttpError } from '@/lib/http'
import type { WorkerBindings } from '@/types/env'

export function clientIp(request: Request): string {
	return (
		request.headers.get('cf-connecting-ip') ||
		request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
		'127.0.0.1'
	)
}

export async function consumeRateLimit(
	env: WorkerBindings,
	key: string,
	limit: number,
	windowSeconds = RATE_WINDOW_SECONDS
): Promise<void> {
	try {
		const currentRaw = await env.RATE_LIMIT.get(key)
		const current = currentRaw ? Number.parseInt(currentRaw, 10) : 0
		if (Number.isFinite(current) && current >= limit) {
			throw new HttpError(429, 'RATE_LIMITED', '操作过于频繁，请稍后再试')
		}
		await env.RATE_LIMIT.put(key, String((Number.isFinite(current) ? current : 0) + 1), {
			expirationTtl: windowSeconds
		})
	} catch (error) {
		if (error instanceof HttpError) {
			throw error
		}
		throw new HttpError(503, 'RATE_LIMIT_UNAVAILABLE', '稍后再试')
	}
}
