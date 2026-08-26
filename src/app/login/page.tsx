'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useEffect, useState } from 'react'

import { Banner, Button, Card, Field, Input, PageShell } from '@/components/ui'
import type { PublicConfig } from '@/types/api'
import { ApiError, api } from '@/web/api'
import { browserFingerprint } from '@/web/fingerprint'
import { Turnstile } from '@/web/turnstile'

export default function LoginPage() {
	const router = useRouter()
	const [qq, setQq] = useState('')
	const [accessKey, setAccessKey] = useState('')
	const [turnstileToken, setTurnstileToken] = useState<string | null>(null)
	const [config, setConfig] = useState<PublicConfig | null>(null)
	const [error, setError] = useState('')
	const [pending, setPending] = useState(false)

	useEffect(() => {
		api<PublicConfig>('/api/config')
			.then(setConfig)
			.catch(() => setError('无法加载人机验证配置'))
	}, [])

	async function onSubmit(event: FormEvent) {
		event.preventDefault()
		if (!turnstileToken) {
			setError('请完成人机验证')
			return
		}
		setPending(true)
		setError('')
		try {
			const result = await api<{ ok: true; qq: string }>('/api/auth/login', {
				method: 'POST',
				body: JSON.stringify({ qq: qq.trim(), accessKey, fingerprint: browserFingerprint(), turnstileToken })
			})
			const requested = new URLSearchParams(window.location.search).get('next')
			const fallback = `/bootloader-unlock?code=${encodeURIComponent(result.qq)}`
			router.replace(requested?.startsWith('/bootloader-unlock?code=') ? requested : fallback)
		} catch (err) {
			setError(err instanceof ApiError ? err.message : '登录失败')
		} finally {
			setPending(false)
		}
	}

	return (
		<PageShell>
			<Card className="mx-auto w-full max-w-md">
				<h1 className="text-2xl font-semibold">买家登录</h1>
				<p className="mt-2 text-sm text-muted-foreground">登录会绑定当前设备。设备变更时需要重新验证访问密钥。</p>
				<form className="mt-6 flex flex-col gap-5" onSubmit={onSubmit}>
					<Field label="QQ 号" error={error}>
						<Input
							inputMode="numeric"
							autoComplete="username"
							value={qq}
							onChange={(event) => setQq(event.target.value)}
							required
						/>
					</Field>
					<Field label="访问密钥">
						<Input
							type="password"
							autoComplete="current-password"
							value={accessKey}
							onChange={(event) => setAccessKey(event.target.value)}
							required
						/>
					</Field>
					{config ? (
						<Turnstile
							siteKey={config.turnstileSiteKey}
							required={config.turnstileRequired}
							onTokenChange={setTurnstileToken}
						/>
					) : null}
					<Banner tone="info">系统不保存访问密钥明文，丢失后需联系管理员处理。</Banner>
					<Button type="submit" disabled={pending || !config || !turnstileToken}>
						{pending ? '正在登录…' : '登录并绑定设备'}
					</Button>
				</form>
			</Card>
		</PageShell>
	)
}
