export class ApiError extends Error {
	readonly status: number
	readonly code: string

	constructor(status: number, code: string, message: string) {
		super(message)
		this.status = status
		this.code = code
	}
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
	if (process.env.NEXT_PUBLIC_API_MODE === 'mock') {
		return mockApi<T>(path, init)
	}
	const headers = new Headers(init.headers)
	if (init.body && !headers.has('content-type')) {
		headers.set('content-type', 'application/json')
	}

	const response = await fetch(path, {
		...init,
		headers,
		credentials: 'include'
	})

	const data = (await response.json().catch(() => null)) as T | { error?: { code?: string; message?: string } } | null

	if (!response.ok) {
		const error = data && typeof data === 'object' && 'error' in data ? data.error : undefined
		throw new ApiError(response.status, error?.code ?? 'UNKNOWN', error?.message ?? '请求失败')
	}

	return data as T
}

import { mockApi } from '@/web/mock-api'
