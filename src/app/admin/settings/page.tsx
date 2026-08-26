'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useCallback, useEffect, useState } from 'react'

import { Banner, Button, Card, Field, Input, PageShell } from '@/components/ui'
import type { AdminSettings, AdminSettingsInput } from '@/types/api'
import { ApiError, api } from '@/web/api'

function toInput(settings: AdminSettings): AdminSettingsInput {
	return {
		productName: settings.productName,
		payAmountCents: settings.payAmountCents,
		qrPayload: settings.qrPayload,
		qrConfigId: settings.qrConfigId,
		orderTtlMinutes: settings.orderTtlMinutes,
		reviewTtlMinutes: settings.reviewTtlMinutes,
		newOrdersEnabled: settings.newOrdersEnabled
	}
}

export default function AdminSettingsPage() {
	const router = useRouter()
	const [settings, setSettings] = useState<AdminSettings | null>(null)
	const [form, setForm] = useState<AdminSettingsInput | null>(null)
	const [error, setError] = useState('')
	const [notice, setNotice] = useState('')
	const [pending, setPending] = useState(false)
	const [rotationPending, setRotationPending] = useState(false)

	const applySettings = useCallback((next: AdminSettings) => {
		setSettings(next)
		setForm(toInput(next))
	}, [])

	const load = useCallback(async () => {
		await api('/api/admin/session')
		applySettings(await api<AdminSettings>('/api/admin/settings'))
	}, [applySettings])

	useEffect(() => {
		load().catch((err: unknown) => {
			if (err instanceof ApiError && err.status === 401) {
				router.replace('/admin/login')
				return
			}
			setError(err instanceof Error ? err.message : '无法读取系统配置')
		})
	}, [load, router])

	async function onSubmit(event: FormEvent) {
		event.preventDefault()
		if (!form) {
			return
		}
		setPending(true)
		setError('')
		setNotice('')
		try {
			const next = await api<AdminSettings>('/api/admin/settings', {
				method: 'PUT',
				body: JSON.stringify(form)
			})
			applySettings(next)
			setNotice('配置已保存，新建订单将立即使用更新后的参数。')
		} catch (err) {
			setError(err instanceof ApiError ? err.message : '保存失败')
		} finally {
			setPending(false)
		}
	}

	async function runSessionRotationDrill() {
		if (!window.confirm('确认执行会话轮换演练？所有买家和管理员网页会话将立即退出，管理员 App 配对不受影响。')) {
			return
		}
		setRotationPending(true)
		setError('')
		try {
			await api('/api/admin/security/session-rotation-drill', {
				method: 'POST',
				body: JSON.stringify({ confirm: true })
			})
			router.replace('/admin/login')
		} catch (err) {
			setError(err instanceof ApiError ? err.message : '会话轮换演练失败')
		} finally {
			setRotationPending(false)
		}
	}

	return (
		<PageShell>
			<div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
				<div>
					<h1 className="text-2xl font-semibold">系统配置</h1>
					<p className="mt-1 text-sm text-muted-foreground">运行时业务参数</p>
				</div>
				<a className="text-sm font-medium text-primary hover:underline" href="/admin/orders">
					返回订单审核
				</a>
			</div>

			{error ? <Banner tone="danger">{error}</Banner> : null}
			{notice ? <Banner tone="success">{notice}</Banner> : null}

			{form && settings ? (
				<Card className="mx-auto w-full max-w-3xl">
					<form className="flex flex-col gap-6" onSubmit={onSubmit}>
						<div className="grid gap-5 sm:grid-cols-2">
							<Field label="商品名称">
								<Input
									maxLength={80}
									value={form.productName}
									onChange={(event) =>
										setForm((current) => (current ? { ...current, productName: event.target.value } : current))
									}
									required
								/>
							</Field>
							<Field label="商品标识" hint="部署级固定值">
								<Input value={settings.productCode} readOnly aria-readonly="true" />
							</Field>
							<Field label="固定金额（分）" hint="3990 = ¥39.90">
								<Input
									type="number"
									min={1}
									max={10_000_000}
									step={1}
									value={form.payAmountCents}
									onChange={(event) =>
										setForm((current) =>
											current ? { ...current, payAmountCents: Number(event.target.value) } : current
										)
									}
									required
								/>
							</Field>
							<Field label="收款码标识" hint="用于订单追溯">
								<Input
									maxLength={80}
									value={form.qrConfigId}
									onChange={(event) =>
										setForm((current) => (current ? { ...current, qrConfigId: event.target.value } : current))
									}
									required
								/>
							</Field>
							<Field label="订单有效期（分钟）">
								<Input
									type="number"
									min={1}
									max={1440}
									step={1}
									value={form.orderTtlMinutes}
									onChange={(event) =>
										setForm((current) =>
											current ? { ...current, orderTtlMinutes: Number(event.target.value) } : current
										)
									}
									required
								/>
							</Field>
							<Field label="待审核时限（分钟）">
								<Input
									type="number"
									min={1}
									max={10080}
									step={1}
									value={form.reviewTtlMinutes}
									onChange={(event) =>
										setForm((current) =>
											current ? { ...current, reviewTtlMinutes: Number(event.target.value) } : current
										)
									}
									required
								/>
							</Field>
						</div>

						<Field label="微信收款码内容" hint="填写二维码中的原始内容，不是图片路径。">
							<textarea
								className="min-h-28 w-full rounded-xl border border-border bg-background px-3 py-2 text-base text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
								maxLength={4096}
								value={form.qrPayload}
								onChange={(event) =>
									setForm((current) => (current ? { ...current, qrPayload: event.target.value } : current))
								}
								required
							/>
						</Field>

						<label className="flex min-h-11 items-center gap-3 border-y border-border py-4 text-sm font-medium">
							<input
								type="checkbox"
								className="size-4 accent-primary"
								checked={form.newOrdersEnabled}
								onChange={(event) =>
									setForm((current) => (current ? { ...current, newOrdersEnabled: event.target.checked } : current))
								}
							/>
							接受新订单
						</label>

						<Banner tone="warning">已创建订单的金额和收款码均为创建时快照，不会因本页保存而改变。</Banner>
						<Button type="submit" disabled={pending}>
							{pending ? '保存中…' : '保存配置'}
						</Button>
					</form>

					<div className="mt-8 border-t border-border pt-6">
						<h2 className="text-base font-semibold">部署级安全配置</h2>
						<p className="mt-2 text-sm leading-6 text-muted-foreground">
							管理员账户密码、Cookie 签名密钥、各类 pepper、Turnstile 密钥、QQ Bot 密钥和允许 Origin 仅通过 Wrangler
							Secret 或环境变量维护。
						</p>
						<div className="mt-4 flex flex-col gap-3 sm:flex-row">
							<a
								className="inline-flex min-h-11 items-center justify-center rounded-xl border border-border bg-card px-4 text-sm font-medium hover:bg-muted"
								href="/api/admin/audit/export">
								导出审计日志
							</a>
							<Button type="button" variant="danger" onClick={runSessionRotationDrill} disabled={rotationPending}>
								{rotationPending ? '正在轮换…' : '执行会话轮换演练'}
							</Button>
						</div>
					</div>
				</Card>
			) : !error ? (
				<Card className="mx-auto w-full max-w-3xl text-sm text-muted-foreground">正在读取配置…</Card>
			) : null}
		</PageShell>
	)
}
