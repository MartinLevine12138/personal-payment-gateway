'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'

import { Banner, Button, Card, Input, PageShell } from '@/components/ui'
import type { AdminDevice } from '@/types/api'
import { ApiError, api } from '@/web/api'

export default function AdminDevicesPage() {
	const router = useRouter()
	const [items, setItems] = useState<AdminDevice[]>([])
	const [qq, setQq] = useState('')
	const [error, setError] = useState('')
	const [busyId, setBusyId] = useState<string | null>(null)

	const load = useCallback(
		async (query = qq) => {
			await api('/api/admin/session')
			const params = query.trim() ? `?qq=${encodeURIComponent(query.trim())}` : ''
			const result = await api<{ items: AdminDevice[] }>(`/api/admin/devices${params}`)
			setItems(result.items)
		},
		[qq]
	)

	useEffect(() => {
		load().catch((err: unknown) => {
			if (err instanceof ApiError && err.status === 401) {
				router.replace('/admin/login')
				return
			}
			setError(err instanceof Error ? err.message : '无法读取设备')
		})
	}, [load, router])

	async function revoke(device: AdminDevice) {
		if (!window.confirm(`确认撤销 ${device.qqMasked} 的此设备？该设备上的所有买家会话会立即失效。`)) {
			return
		}
		setBusyId(device.id)
		setError('')
		try {
			await api(`/api/admin/devices/${device.id}/revoke`, { method: 'POST', body: JSON.stringify({ confirm: true }) })
			await load()
		} catch (err) {
			setError(err instanceof ApiError ? err.message : '撤销设备失败')
		} finally {
			setBusyId(null)
		}
	}

	return (
		<PageShell>
			<div className="flex flex-col gap-5">
				<div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
					<div>
						<h1 className="text-2xl font-semibold">设备管理</h1>
						<p className="mt-1 text-sm text-muted-foreground">撤销设备会同时使该设备上的买家会话失效。</p>
					</div>
					<a className="text-sm font-medium text-primary hover:underline" href="/admin/orders">
						返回订单审核
					</a>
				</div>
				<div className="flex gap-3">
					<Input
						value={qq}
						inputMode="numeric"
						placeholder="按 QQ 筛选"
						onChange={(event) => setQq(event.target.value)}
					/>
					<Button
						type="button"
						variant="secondary"
						onClick={() => load().catch((err: unknown) => setError(err instanceof Error ? err.message : '查询失败'))}>
						查询
					</Button>
				</div>
				{error ? <Banner tone="danger">{error}</Banner> : null}
				{items.length === 0 ? <Card>没有匹配的设备。</Card> : null}
				{items.map((device) => (
					<Card key={device.id}>
						<div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
							<dl className="grid gap-1 text-sm">
								<div>
									<dt className="inline text-muted-foreground">QQ：</dt>
									<dd className="inline font-medium">{device.qqMasked}</dd>
								</div>
								<div>
									<dt className="inline text-muted-foreground">最近使用：</dt>
									<dd className="inline">{new Date(device.lastSeenAt).toLocaleString()}</dd>
								</div>
								<div>
									<dt className="inline text-muted-foreground">状态：</dt>
									<dd className="inline">{device.status === 'ACTIVE' ? '有效' : '已撤销'}</dd>
								</div>
							</dl>
							{device.status === 'ACTIVE' ? (
								<Button type="button" variant="danger" onClick={() => revoke(device)} disabled={busyId === device.id}>
									撤销设备
								</Button>
							) : null}
						</div>
					</Card>
				))}
			</div>
		</PageShell>
	)
}
