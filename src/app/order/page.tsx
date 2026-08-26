'use client'

import { usePathname, useRouter } from 'next/navigation'
import { type FormEvent, useCallback, useEffect, useState } from 'react'

import { Banner, Button, Card, Field, Input, PageShell } from '@/components/ui'
import { formatCnyFromCents } from '@/lib/money'
import type { PublicConfig, PublicOrder } from '@/types/api'
import { ApiError, api } from '@/web/api'
import { tokenFromPath } from '@/web/path-token'
import { useInterval } from '@/web/poll'
import { STATUS_LABEL, TERMINAL_STATUSES } from '@/web/status'

export default function OrderPage() {
	const router = useRouter()
	const pathname = usePathname()
	const token = tokenFromPath('order', pathname)
	const [order, setOrder] = useState<PublicOrder | null>(null)
	const [pollMs, setPollMs] = useState<number | null>(15_000)
	const [error, setError] = useState('')
	const [accessKey, setAccessKey] = useState('')
	const [accessKeyConfirm, setAccessKeyConfirm] = useState('')
	const [accessKeyPending, setAccessKeyPending] = useState(false)
	const [accessKeyNotice, setAccessKeyNotice] = useState('')

	const load = useCallback(async () => {
		if (!token) {
			return
		}
		const next = await api<PublicOrder>(`/api/orders/${encodeURIComponent(token)}`)
		setOrder(next)
		if (TERMINAL_STATUSES.includes(next.status)) {
			setPollMs(null)
		}
	}, [token])

	useEffect(() => {
		api<PublicConfig>('/api/config')
			.then((config) => {
				setPollMs((current) => (current === null ? null : config.pollIntervalMs))
			})
			.catch(() => undefined)
	}, [])

	useEffect(() => {
		if (!token) {
			setError('订单链接无效')
			return
		}
		load().catch((err: unknown) => {
			setError(err instanceof ApiError ? err.message : '无法读取订单')
		})
	}, [load, token])

	useInterval(() => {
		load().catch(() => undefined)
	}, pollMs)

	async function setKey(event: FormEvent) {
		event.preventDefault()
		if (!token) {
			return
		}
		if (accessKey !== accessKeyConfirm) {
			setError('两次输入的访问密钥不一致')
			return
		}
		setAccessKeyPending(true)
		setError('')
		try {
			await api('/api/auth/set-access-key', {
				method: 'POST',
				body: JSON.stringify({ publicToken: token, accessKey })
			})
			setAccessKey('')
			setAccessKeyConfirm('')
			setAccessKeyNotice('访问密钥已设置。请使用 QQ 号和该密钥登录。')
			await load()
		} catch (err) {
			setError(err instanceof ApiError ? err.message : '设置访问密钥失败')
		} finally {
			setAccessKeyPending(false)
		}
	}

	return (
		<PageShell>
			<Card className="mx-auto w-full max-w-xl">
				<h1 className="text-2xl font-semibold">订单状态</h1>
				{error ? (
					<div className="mt-4">
						<Banner tone="danger">{error}</Banner>
					</div>
				) : null}
				{order ? (
					<div className="mt-6 flex flex-col gap-4">
						<p className="text-sm text-muted-foreground">
							金额 {formatCnyFromCents(order.payAmountCents)} · 备注 {order.paymentMemo}
						</p>
						<p className="text-xl font-semibold">{STATUS_LABEL[order.status]}</p>
						{order.status === 'AWAITING_REVIEW' || order.status === 'REVIEW_REQUIRED' ? (
							<Banner tone="info">已收到付款申报。管理员核对微信收款后才会开通，页面每 15 秒刷新一次。</Banner>
						) : null}
						{order.status === 'APPROVED' && order.accessKeySetupAvailable ? (
							<form className="flex flex-col gap-4 border-t border-border pt-5" onSubmit={setKey}>
								<Banner tone="success">审核已通过。请立即设置访问密钥；此订单链接仅可设置一次。</Banner>
								<Field label="访问密钥" hint="12 到 128 个字符，请妥善保管。">
									<Input
										type="password"
										autoComplete="new-password"
										value={accessKey}
										onChange={(event) => setAccessKey(event.target.value)}
										required
									/>
								</Field>
								<Field label="确认访问密钥">
									<Input
										type="password"
										autoComplete="new-password"
										value={accessKeyConfirm}
										onChange={(event) => setAccessKeyConfirm(event.target.value)}
										required
									/>
								</Field>
								<Button type="submit" disabled={accessKeyPending}>
									{accessKeyPending ? '正在设置…' : '设置访问密钥'}
								</Button>
							</form>
						) : null}
						{order.status === 'APPROVED' && !order.accessKeySetupAvailable ? (
							<Banner tone="success">
								访问密钥已设置。{' '}
								<button type="button" className="font-medium underline" onClick={() => router.push('/login')}>
									前往登录
								</button>
							</Banner>
						) : null}
						{accessKeyNotice ? <Banner tone="success">{accessKeyNotice}</Banner> : null}
						{order.status === 'REJECTED' ? <Banner tone="danger">未确认到账。{order.rejectReason}</Banner> : null}
						{order.status === 'EXPIRED' ? (
							<Banner tone="warning">
								未在有效时间内申报付款。如已转账，请不要再创建相同备注的新订单，并联系管理员补核。
							</Banner>
						) : null}
						{order.status === 'PENDING_PAYMENT' ? (
							<a
								className="text-sm font-medium text-primary underline-offset-4 hover:underline"
								href={`/pay/${order.publicToken}`}>
								返回付款页
							</a>
						) : null}
					</div>
				) : null}
			</Card>
		</PageShell>
	)
}
