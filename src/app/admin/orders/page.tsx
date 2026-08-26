'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'

import { Banner, Button, Card, PageShell } from '@/components/ui'
import { formatCnyFromCents } from '@/lib/money'
import type { AdminOrder, AdminOrderList } from '@/types/api'
import { ApiError, api } from '@/web/api'
import { STATUS_LABEL } from '@/web/status'

export default function AdminOrdersPage() {
	const router = useRouter()
	const [items, setItems] = useState<AdminOrder[]>([])
	const [error, setError] = useState('')
	const [status, setStatus] = useState('open')
	const [busyId, setBusyId] = useState<string | null>(null)
	const [reason, setReason] = useState<Record<string, string>>({})
	const [nextCursor, setNextCursor] = useState<string | null>(null)
	const [loadingMore, setLoadingMore] = useState(false)
	const [logoutPending, setLogoutPending] = useState(false)

	const load = useCallback(
		async (cursor?: string) => {
			await api('/api/admin/session')
			const params = new URLSearchParams({ status, limit: '50' })
			if (cursor) {
				params.set('cursor', cursor)
			}
			const list = await api<AdminOrderList>(`/api/admin/orders?${params.toString()}`)
			setItems((current) => (cursor ? [...current, ...list.items] : list.items))
			setNextCursor(list.nextCursor)
		},
		[status]
	)

	useEffect(() => {
		load().catch((err: unknown) => {
			if (err instanceof ApiError && err.status === 401) {
				router.replace('/admin/login')
				return
			}
			setError(err instanceof Error ? err.message : '无法加载订单')
		})
	}, [load, router])

	async function loadMore() {
		if (!nextCursor) {
			return
		}
		setLoadingMore(true)
		setError('')
		try {
			await load(nextCursor)
		} catch (err) {
			setError(err instanceof ApiError ? err.message : '无法加载更多订单')
		} finally {
			setLoadingMore(false)
		}
	}

	async function logout() {
		setLogoutPending(true)
		try {
			await api('/api/admin/logout', { method: 'POST', body: '{}' })
		} finally {
			router.replace('/admin/login')
		}
	}

	async function approve(order: AdminOrder) {
		const confirmed = window.confirm(
			`确认已在微信收款中看到 ${formatCnyFromCents(order.payAmountCents)}，备注 ${order.paymentMemo}，QQ ${order.qqMasked}？`
		)
		if (!confirmed) {
			return
		}
		setBusyId(order.id)
		setError('')
		try {
			await api(`/api/admin/orders/${order.id}/approve`, {
				method: 'POST',
				body: JSON.stringify({ confirm: true })
			})
			await load()
		} catch (err) {
			setError(err instanceof ApiError ? err.message : '确认失败')
		} finally {
			setBusyId(null)
		}
	}

	async function reject(order: AdminOrder) {
		const value = (reason[order.id] ?? '').trim()
		setBusyId(order.id)
		setError('')
		try {
			await api(`/api/admin/orders/${order.id}/reject`, {
				method: 'POST',
				body: JSON.stringify({ reason: value })
			})
			await load()
		} catch (err) {
			setError(err instanceof ApiError ? err.message : '拒绝失败')
		} finally {
			setBusyId(null)
		}
	}

	return (
		<PageShell>
			<div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
				<div>
					<h1 className="text-2xl font-semibold">订单审核</h1>
					<p className="mt-1 text-sm text-muted-foreground">
						不要只根据买家点击发货。先核对应收金额、时间窗口和备注码。
					</p>
				</div>
				<div className="flex items-end gap-3">
					<label className="text-sm">
						<span className="mr-2 text-muted-foreground">筛选</span>
						<select
							className="min-h-11 rounded-xl border border-border bg-card px-3"
							value={status}
							onChange={(event) => setStatus(event.target.value)}>
							<option value="open">待处理</option>
							<option value="AWAITING_REVIEW">待审核</option>
							<option value="REVIEW_REQUIRED">超时待核</option>
							<option value="PENDING_PAYMENT">待付款</option>
							<option value="APPROVED">已通过</option>
							<option value="REJECTED">已拒绝</option>
							<option value="EXPIRED">已过期</option>
							<option value="all">全部</option>
						</select>
					</label>
					<Button type="button" variant="secondary" onClick={logout} disabled={logoutPending}>
						退出
					</Button>
				</div>
			</div>
			{error ? <Banner tone="danger">{error}</Banner> : null}
			<div className="mt-4 flex flex-col gap-4">
				{items.length === 0 ? <Card>当前没有订单。</Card> : null}
				{items.map((order) => (
					<Card key={order.id}>
						<div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
							<dl className="grid gap-2 text-sm sm:grid-cols-2">
								<div>
									<dt className="text-muted-foreground">QQ</dt>
									<dd className="font-medium">{order.qqMasked}</dd>
								</div>
								<div>
									<dt className="text-muted-foreground">金额</dt>
									<dd className="font-semibold tabular-nums">{formatCnyFromCents(order.payAmountCents)}</dd>
								</div>
								<div>
									<dt className="text-muted-foreground">备注码</dt>
									<dd className="font-mono font-semibold">{order.paymentMemo}</dd>
								</div>
								<div>
									<dt className="text-muted-foreground">状态</dt>
									<dd>{STATUS_LABEL[order.status]}</dd>
								</div>
								<div>
									<dt className="text-muted-foreground">创建时间</dt>
									<dd>{new Date(order.createdAt).toLocaleString()}</dd>
								</div>
								<div>
									<dt className="text-muted-foreground">申报时间</dt>
									<dd>{order.submittedAt ? new Date(order.submittedAt).toLocaleString() : '未申报'}</dd>
								</div>
							</dl>
							{order.status === 'AWAITING_REVIEW' || order.status === 'REVIEW_REQUIRED' ? (
								<div className="flex min-w-64 flex-col gap-3">
									<Button type="button" onClick={() => approve(order)} disabled={busyId === order.id}>
										确认到账
									</Button>
									<textarea
										className="min-h-20 rounded-xl border border-border bg-background px-3 py-2 text-sm"
										placeholder="拒绝原因"
										value={reason[order.id] ?? ''}
										onChange={(event) => setReason((current) => ({ ...current, [order.id]: event.target.value }))}
									/>
									<Button type="button" variant="danger" onClick={() => reject(order)} disabled={busyId === order.id}>
										拒绝
									</Button>
								</div>
							) : null}
						</div>
					</Card>
				))}
				{nextCursor ? (
					<Button type="button" variant="secondary" onClick={loadMore} disabled={loadingMore}>
						{loadingMore ? '正在加载…' : '加载更多'}
					</Button>
				) : null}
			</div>
		</PageShell>
	)
}
