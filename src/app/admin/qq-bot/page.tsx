'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'

import { Banner, Button, Card, PageShell } from '@/components/ui'
import type { AdminQqBotStatus, QqBotBindCode } from '@/types/api'
import { ApiError, api } from '@/web/api'

export default function AdminQqBotPage() {
	const router = useRouter()
	const [status, setStatus] = useState<AdminQqBotStatus | null>(null)
	const [bindCode, setBindCode] = useState<QqBotBindCode | null>(null)
	const [error, setError] = useState('')
	const [notice, setNotice] = useState('')
	const [pending, setPending] = useState(false)

	const load = useCallback(async () => {
		await api('/api/admin/session')
		setStatus(await api<AdminQqBotStatus>('/api/admin/qq-bot'))
	}, [])

	useEffect(() => {
		load().catch((err: unknown) => {
			if (err instanceof ApiError && err.status === 401) {
				router.replace('/admin/login')
				return
			}
			setError(err instanceof Error ? err.message : '无法读取 QQ Bot 状态')
		})
	}, [load, router])

	async function createBindCode() {
		setPending(true)
		setError('')
		setNotice('')
		try {
			const code = await api<QqBotBindCode>('/api/admin/qq-bot/bind-code', { method: 'POST', body: '{}' })
			setBindCode(code)
		} catch (err) {
			setError(err instanceof ApiError ? err.message : '无法生成绑定码')
		} finally {
			setPending(false)
		}
	}

	async function copyBindCommand() {
		if (!bindCode) {
			return
		}
		try {
			await navigator.clipboard.writeText(`bind ${bindCode.code}`)
			setNotice('绑定命令已复制。')
		} catch {
			setError('无法复制绑定命令')
		}
	}

	async function removeBinding() {
		if (!window.confirm('确认解除当前 QQ Bot 绑定？')) {
			return
		}
		setPending(true)
		setError('')
		setNotice('')
		try {
			await api('/api/admin/qq-bot/binding', { method: 'DELETE', body: '{}' })
			setBindCode(null)
			await load()
			setNotice('QQ Bot 已解绑。')
		} catch (err) {
			setError(err instanceof ApiError ? err.message : '解绑失败')
		} finally {
			setPending(false)
		}
	}

	return (
		<PageShell>
			<div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
				<div>
					<h1 className="text-2xl font-semibold">QQ Bot</h1>
					<p className="mt-1 text-sm text-muted-foreground">订单待审核通知</p>
				</div>
				<a className="text-sm font-medium text-primary hover:underline" href="/admin/orders">
					返回订单审核
				</a>
			</div>

			{error ? <Banner tone="danger">{error}</Banner> : null}
			{notice ? <Banner tone="success">{notice}</Banner> : null}

			{status ? (
				<div className="flex flex-col gap-4">
					<Card>
						<div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
							<div>
								<h2 className="text-base font-semibold">服务状态</h2>
								<p className="mt-1 text-sm text-muted-foreground">
									{status.configured ? '密钥已配置' : 'QQ Bot 密钥尚未配置'}
								</p>
							</div>
							<span
								className={`inline-flex min-h-8 items-center self-start rounded-md px-3 text-sm font-medium sm:self-auto ${
									status.binding?.activePushEnabled ? 'bg-teal-50 text-teal-900' : 'bg-muted text-muted-foreground'
								}`}>
								{status.binding?.activePushEnabled ? '推送已开启' : '未绑定'}
							</span>
						</div>
					</Card>

					{status.binding ? (
						<Card>
							<div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
								<dl className="grid gap-2 text-sm">
									<div>
										<dt className="text-muted-foreground">已绑定 OpenID</dt>
										<dd className="mt-1 font-mono font-medium">{status.binding.userOpenidMasked}</dd>
									</div>
									<div>
										<dt className="text-muted-foreground">绑定时间</dt>
										<dd className="mt-1">{new Date(status.binding.boundAt).toLocaleString()}</dd>
									</div>
								</dl>
								<Button type="button" variant="danger" onClick={removeBinding} disabled={pending}>
									解除绑定
								</Button>
							</div>
						</Card>
					) : (
						<Card>
							<div className="flex flex-col gap-4">
								<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
									<h2 className="text-base font-semibold">绑定管理员</h2>
									<Button type="button" onClick={createBindCode} disabled={pending || !status.configured}>
										生成绑定码
									</Button>
								</div>
								{bindCode ? (
									<div className="border-t border-border pt-4">
										<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
											<code className="overflow-x-auto rounded-md bg-muted px-3 py-3 text-sm font-semibold">
												bind {bindCode.code}
											</code>
											<Button type="button" variant="secondary" onClick={copyBindCommand}>
												复制命令
											</Button>
										</div>
										<p className="mt-3 text-sm text-muted-foreground">
											有效至 {new Date(bindCode.expiresAt).toLocaleString()}
										</p>
									</div>
								) : null}
							</div>
						</Card>
					)}
				</div>
			) : !error ? (
				<Card className="text-sm text-muted-foreground">正在读取 QQ Bot 状态…</Card>
			) : null}
		</PageShell>
	)
}
