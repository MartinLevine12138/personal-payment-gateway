'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useEffect, useState } from 'react'

import { Banner, Button, Card, Field, Input, PageShell } from '@/components/ui'
import { formatCnyFromCents } from '@/lib/money'
import type { PublicConfig, PublicOrder } from '@/types/api'
import { ApiError, api } from '@/web/api'
import { Turnstile } from '@/web/turnstile'

export default function HomePage() {
	const router = useRouter()
	const [config, setConfig] = useState<PublicConfig | null>(null)
	const [qq, setQq] = useState('')
	const [error, setError] = useState('')
	const [pending, setPending] = useState(false)
	const [turnstileToken, setTurnstileToken] = useState<string | null>(null)

	useEffect(() => {
		api<PublicConfig>('/api/config')
			.then(setConfig)
			.catch((err: unknown) => {
				setError(err instanceof Error ? err.message : '无法加载商品信息')
			})
	}, [])

	async function onSubmit(event: FormEvent) {
		event.preventDefault()
		setError('')
		if (!turnstileToken) {
			setError('请完成人机验证')
			return
		}
		setPending(true)
		try {
			const order = await api<PublicOrder>('/api/orders', {
				method: 'POST',
				body: JSON.stringify({ qq: qq.trim(), turnstileToken })
			})
			router.push(`/pay/${order.publicToken}`)
		} catch (err) {
			setError(err instanceof ApiError ? err.message : '下单失败')
		} finally {
			setPending(false)
		}
	}

	return (
		<PageShell>
			<div className="grid gap-8 lg:grid-cols-[1.2fr_0.8fr]">
				<div className="flex flex-col gap-4">
					<p className="text-sm font-medium text-primary">人工核款授权</p>
					<h1 className="max-w-xl text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
						{config?.productName ?? '设备解锁授权'}
					</h1>
					<p className="max-w-xl text-base leading-7 text-muted-foreground">
						付款后由管理员核对微信收款记录，不会自动到账。请按展示金额转账，并填写系统生成的备注码。
					</p>
				</div>
				<Card>
					<form className="flex flex-col gap-5" onSubmit={onSubmit}>
						<div>
							<p className="text-sm text-muted-foreground">应付金额</p>
							<p className="mt-1 text-3xl font-semibold tabular-nums">
								{formatCnyFromCents(config?.payAmountCents ?? 3990)}
							</p>
						</div>
						<Field label="QQ 号" hint="用于开通后登录，请填写本人号码。" error={error}>
							<Input
								inputMode="numeric"
								autoComplete="off"
								placeholder="5 到 12 位数字"
								value={qq}
								onChange={(event) => setQq(event.target.value)}
								required
							/>
						</Field>
						<Banner tone="warning">
							本服务使用微信个人收款码，系统只能记录「管理员已确认」，不能证明微信已到账。备注可能不会出现在收款记录中。
						</Banner>
						{config ? (
							<Turnstile
								siteKey={config.turnstileSiteKey}
								required={config.turnstileRequired}
								onTokenChange={setTurnstileToken}
							/>
						) : null}
						<Button type="submit" disabled={pending || !config || !turnstileToken || config.newOrdersEnabled === false}>
							{pending ? '正在创建订单…' : '创建订单'}
						</Button>
						{config && !config.newOrdersEnabled ? <p className="text-sm text-destructive">暂时停止新购。</p> : null}
					</form>
				</Card>
			</div>
		</PageShell>
	)
}
