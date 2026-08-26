import { HttpError } from '@/lib/http'
import type { WorkerBindings } from '@/types/env'

type TurnstileResponse = {
	success?: boolean
}

export async function verifyTurnstile(env: WorkerBindings, token: unknown, ip: string): Promise<void> {
	if (typeof token !== 'string' || token.length < 1 || token.length > 4096) {
		throw new HttpError(400, 'TURNSTILE', '请完成人机验证')
	}

	if (env.TURNSTILE_SECRET === 'dev-bypass') {
		return
	}

	const body = new URLSearchParams({
		secret: env.TURNSTILE_SECRET,
		response: token,
		remoteip: ip
	})

	const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
		method: 'POST',
		body
	})
	const result = (await response.json()) as TurnstileResponse
	if (!result.success) {
		throw new HttpError(400, 'TURNSTILE', '人机验证失败，请重试')
	}
}
