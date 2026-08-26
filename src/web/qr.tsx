'use client'

import { useMemo } from 'react'
import { encode } from 'uqr'

export function QrCode({ payload, label, caption }: { payload: string; label: string; caption?: string }) {
	const qr = useMemo(() => encode(payload, { border: 2, ecc: 'M' }), [payload])
	const path = useMemo(() => {
		const cells: string[] = []
		for (let y = 0; y < qr.size; y += 1) {
			for (let x = 0; x < qr.size; x += 1) {
				if (qr.data[y][x]) {
					cells.push(`M${x} ${y}h1v1h-1z`)
				}
			}
		}
		return cells.join('')
	}, [qr])

	return (
		<figure className="flex flex-col items-center gap-3">
			<svg
				role="img"
				aria-label={label}
				viewBox={`0 0 ${qr.size} ${qr.size}`}
				className="h-56 w-56 rounded-2xl border border-border bg-white p-3 shadow-sm">
				<rect width={qr.size} height={qr.size} fill="#ffffff" />
				<path d={path} fill="#0f172a" />
			</svg>
			<figcaption className="text-sm text-muted-foreground">{caption ?? '请使用微信扫码，并按页面金额转账'}</figcaption>
		</figure>
	)
}
