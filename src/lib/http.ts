export class HttpError extends Error {
	readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 415 | 429 | 500 | 503
	readonly code: string

	constructor(status: 400 | 401 | 403 | 404 | 409 | 410 | 413 | 415 | 429 | 500 | 503, code: string, message: string) {
		super(message)
		this.status = status
		this.code = code
	}
}

export function errorJson(error: HttpError | { status?: number; code?: string; message?: string }) {
	return {
		error: {
			code: error.code ?? 'INTERNAL',
			message: error.message ?? '服务暂时不可用'
		}
	}
}

export const noStore = {
	'Cache-Control': 'no-store',
	Pragma: 'no-cache'
}
