'use client'

import { usePathname, useRouter } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'

import { Banner, Button, Card, PageShell } from '@/components/ui'
import { formatCnyFromCents } from '@/lib/money'
import type { PublicConfig, PublicOrder } from '@/types/api'
import { ApiError, api } from '@/web/api'
import { tokenFromPath } from '@/web/path-token'
import { formatRemaining, useCountdown } from '@/web/poll'
import { QrCode } from '@/web/qr'
import { STATUS_LABEL } from '@/web/status'
import { Turnstile } from '@/web/turnstile'

export default function PayPage() {
	const pathname = usePathname()
	const router = useRouter()
	const token = tokenFromPath('pay', pathname)
	const [order, setOrder] = useState<PublicOrder | null>(null)
	const [error, setError] = useState('')
	const [pending, setPending] = useState(false)
	const [config, setConfig] = useState<PublicConfig | null>(null)
	const [turnstileToken, setTurnstileToken] = useState<string | null>(null)
	const remaining = useCountdown(order?.status === 'PENDING_PAYMENT' ? order.expiresAt : null)

	const load = useCallback(async () => {
		if (!token) {
			return
		}
		const next = await api<PublicOrder>(`/api/orders/${encodeURIComponent(token)}`)
		setOrder(next)
		if (next.status !== 'PENDING_PAYMENT') {
			router.replace(`/order/${next.publicToken}`)
		}
	}, [router, token])

	useEffect(() => {
		api<PublicConfig>('/api/config')
			.then(setConfig)
			.catch(() => setError('无法加载人机验证配置'))
	}, [])

	useEffect(() => {
		if (!token) {
			setError('支付链接无效')
			return
		}
		load().catch((err: unknown) => {
			setError(err instanceof ApiError ? err.message : '无法读取订单')
		})
	}, [load, token])

	async function declarePaid() {
		if (!token || !turnstileToken) {
			setError('请完成人机验证')
			return
		}
		setPending(true)
		setError('')
		try {
			const next = await api<PublicOrder>(`/api/orders/${encodeURIComponent(token)}/paid`, {
				method: 'POST',
				body: JSON.stringify({ turnstileToken })
			})
			router.push(`/order/${next.publicToken}`)
		} catch (err) {
			setError(err instanceof ApiError ? err.message : '申报失败')
		} finally {
			setPending(false)
		}
	}

	async function copy(value: string) {
		await navigator.clipboard.writeText(value)
	}

	return (
		<PageShell>
			<Card className="mx-auto w-full max-w-xl">
				<h1 className="text-2xl font-semibold">扫码付款</h1>
				<p className="mt-2 text-sm leading-6 text-muted-foreground">
					微信个人码通常不会预填金额。请按下面金额输入，转账时填写备注码。点击「我已付款」只是申报，不会立即开通。
				</p>
				{error ? (
					<div className="mt-4">
						<Banner tone="danger">{error}</Banner>
					</div>
				) : null}
				{order ? (
					<div className="mt-6 flex flex-col gap-6">
						{order.qrPayload ? <QrCode payload={order.qrPayload} label="微信收款码" /> : null}
						<dl className="grid gap-4">
							<div className="flex items-end justify-between gap-4">
								<dt className="text-sm text-muted-foreground">应付金额</dt>
								<dd className="text-3xl font-semibold tabular-nums">{formatCnyFromCents(order.payAmountCents)}</dd>
							</div>
							<div className="flex items-center justify-between gap-4">
								<dt className="text-sm text-muted-foreground">转账备注</dt>
								<dd className="flex items-center gap-2 font-mono text-lg font-semibold tracking-wide">
									{order.paymentMemo}
									<Button
										type="button"
										variant="secondary"
										className="min-h-9 px-3 text-xs"
										onClick={() => copy(order.paymentMemo)}>
										复制
									</Button>
								</dd>
							</div>
							<div className="flex items-center justify-between">
								<dt className="text-sm text-muted-foreground">剩余时间</dt>
								<dd className="font-mono tabular-nums">{formatRemaining(remaining)}</dd>
							</div>
							<div className="flex items-center justify-between">
								<dt className="text-sm text-muted-foreground">状态</dt>
								<dd>{STATUS_LABEL[order.status]}</dd>
							</div>
						</dl>
						<Banner tone="warning">
							管理员将核对金额、时间和备注码。未填写备注时仍可能被人工处理，但不会自动授权。
						</Banner>
						{config ? (
							<Turnstile
								siteKey={config.turnstileSiteKey}
								required={config.turnstileRequired}
								onTokenChange={setTurnstileToken}
							/>
						) : null}
						<Button
							type="button"
							onClick={declarePaid}
							disabled={pending || remaining === 0 || !config || !turnstileToken}>
							{pending ? '正在提交…' : '我已付款'}
						</Button>
					</div>
				) : null}
			</Card>
		</PageShell>
	)
}
