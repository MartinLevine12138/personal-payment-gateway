import { useEffect, useState } from 'react'

export function useInterval(callback: () => void, delay: number | null) {
	useEffect(() => {
		if (delay === null) {
			return
		}
		const id = window.setInterval(callback, delay)
		return () => window.clearInterval(id)
	}, [callback, delay])
}

export function useCountdown(expiresAt: number | null): number {
	const [remaining, setRemaining] = useState(() => (expiresAt ? Math.max(0, expiresAt - Date.now()) : 0))

	useEffect(() => {
		if (!expiresAt) {
			setRemaining(0)
			return
		}
		const tick = () => setRemaining(Math.max(0, expiresAt - Date.now()))
		tick()
		const id = window.setInterval(tick, 250)
		return () => window.clearInterval(id)
	}, [expiresAt])

	return remaining
}

export function formatRemaining(ms: number): string {
	const total = Math.max(0, Math.ceil(ms / 1000))
	const minutes = Math.floor(total / 60)
	const seconds = total % 60
	return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}
