'use client'

import { useEffect, useRef, useState } from 'react'

type TurnstileApi = {
	render: (
		container: HTMLElement,
		options: {
			sitekey: string
			callback: (token: string) => void
			'expired-callback': () => void
			'error-callback': () => void
		}
	) => string
	remove: (widgetId: string) => void
}

declare global {
	interface Window {
		turnstile?: TurnstileApi
	}
}

let scriptPromise: Promise<TurnstileApi> | null = null

function loadTurnstile(): Promise<TurnstileApi> {
	if (window.turnstile) {
		return Promise.resolve(window.turnstile)
	}
	if (scriptPromise) {
		return scriptPromise
	}

	scriptPromise = new Promise((resolve, reject) => {
		const script = document.createElement('script')
		script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
		script.async = true
		script.defer = true
		script.onload = () => {
			if (window.turnstile) {
				resolve(window.turnstile)
				return
			}
			reject(new Error('Turnstile 未加载'))
		}
		script.onerror = () => reject(new Error('Turnstile 加载失败'))
		document.head.appendChild(script)
	})

	return scriptPromise.catch((error: unknown) => {
		scriptPromise = null
		throw error
	})
}

export function Turnstile({
	siteKey,
	required,
	onTokenChange
}: {
	siteKey: string | null
	required: boolean
	onTokenChange: (token: string | null) => void
}) {
	const containerRef = useRef<HTMLDivElement | null>(null)
	const callbackRef = useRef(onTokenChange)
	const [error, setError] = useState('')

	useEffect(() => {
		callbackRef.current = onTokenChange
	}, [onTokenChange])

	useEffect(() => {
		let disposed = false
		let widgetId: string | null = null
		setError('')

		if (!siteKey) {
			callbackRef.current(required ? null : 'dev-bypass')
			if (required) {
				setError('人机验证尚未配置，暂时无法继续。')
			}
			return
		}

		callbackRef.current(null)
		loadTurnstile()
			.then((turnstile) => {
				if (disposed || !containerRef.current) {
					return
				}
				widgetId = turnstile.render(containerRef.current, {
					sitekey: siteKey,
					callback: (token) => callbackRef.current(token),
					'expired-callback': () => callbackRef.current(null),
					'error-callback': () => {
						callbackRef.current(null)
						setError('人机验证失败，请刷新后重试。')
					}
				})
			})
			.catch(() => {
				if (!disposed) {
					callbackRef.current(null)
					setError('人机验证加载失败，请检查网络后重试。')
				}
			})

		return () => {
			disposed = true
			if (widgetId && window.turnstile) {
				window.turnstile.remove(widgetId)
			}
		}
	}, [required, siteKey])

	if (!siteKey && !required) {
		return null
	}

	return (
		<div className="flex flex-col gap-2">
			<div ref={containerRef} />
			{error ? <p className="text-sm text-destructive">{error}</p> : null}
		</div>
	)
}
