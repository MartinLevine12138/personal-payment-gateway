'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'

import { Banner, Button, Card, PageShell } from '@/components/ui'
import { ApiError, api } from '@/web/api'

type MyEntitlements = {
	qq: string
	entitlements: Array<{ productCode: string; status: string; startsAt: number; endsAt: number | null }>
}

export default function BootloaderUnlockPage() {
	const router = useRouter()
	const [data, setData] = useState<MyEntitlements | null>(null)
	const [error, setError] = useState('')

	useEffect(() => {
		api<MyEntitlements>('/api/entitlements/me')
			.then(setData)
			.catch((err: unknown) => {
				if (err instanceof ApiError && err.status === 401) {
					router.replace('/login')
					return
				}
				setError(err instanceof Error ? err.message : '无法读取授权')
			})
	}, [router])

	async function logout() {
		await api('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => undefined)
		router.replace('/')
	}

	return (
		<PageShell>
			<Card className="mx-auto w-full max-w-xl">
				<h1 className="text-2xl font-semibold">设备解锁</h1>
				{error ? <Banner tone="danger">{error}</Banner> : null}
				{data ? (
					<div className="mt-5 flex flex-col gap-4">
						<Banner tone="success">已验证 QQ {data.qq} 的有效授权与当前设备会话。</Banner>
						{data.entitlements.map((entitlement) => (
							<div key={entitlement.productCode} className="border-y border-border py-4 text-sm">
								<p className="font-semibold">{entitlement.productCode}</p>
								<p className="mt-1 text-muted-foreground">授权状态：{entitlement.status}</p>
							</div>
						))}
						<Button type="button" variant="secondary" onClick={logout}>
							退出当前设备
						</Button>
					</div>
				) : !error ? (
					<div className="mt-4">
						<Banner tone="info">正在验证设备和授权…</Banner>
					</div>
				) : null}
			</Card>
		</PageShell>
	)
}
