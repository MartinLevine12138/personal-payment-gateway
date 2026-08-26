'use client'

import { type FormEvent, useEffect, useState } from 'react'

import { Banner, Button, Card, Field, Input, PageShell } from '@/components/ui'
import { QrCode } from '@/web/qr'

type InitializationStatus = { initialized: boolean }
type Pairing = { pairingUri: string; expiresAt: number }

type LocalConfiguration = {
	appOrigin: string
	appPublicOrigin: string
	cookieSigningKey: string
	devicePepper: string
	sessionPepper: string
	fingerprintPepper: string
	accessKeyPepper: string
	initializationSecret: string
	turnstileSecret: string
	turnstileSiteKey: string
	wechatQrPayload: string
	productName: string
	payAmountCents: string
}

function randomSecret(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32))
	let binary = ''
	for (const byte of bytes) {
		binary += String.fromCharCode(byte)
	}
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

function initialConfiguration(): LocalConfiguration {
	const origin = typeof window === 'undefined' ? 'http://localhost:3000' : window.location.origin
	return {
		appOrigin: origin,
		appPublicOrigin: origin,
		cookieSigningKey: randomSecret(),
		devicePepper: randomSecret(),
		sessionPepper: randomSecret(),
		fingerprintPepper: randomSecret(),
		accessKeyPepper: randomSecret(),
		initializationSecret: randomSecret(),
		turnstileSecret: 'dev-bypass',
		turnstileSiteKey: '',
		wechatQrPayload: '',
		productName: '设备解锁授权',
		payAmountCents: '3990'
	}
}

async function responseError(response: Response): Promise<string> {
	const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null
	return body?.error?.message ?? '请求失败'
}

export default function SetupPage() {
	const [status, setStatus] = useState<InitializationStatus | null>(null)
	const [configuration, setConfiguration] = useState<LocalConfiguration | null>(null)
	const [username, setUsername] = useState('admin')
	const [password, setPassword] = useState('')
	const [passwordConfirm, setPasswordConfirm] = useState('')
	const [pairing, setPairing] = useState<Pairing | null>(null)
	const [error, setError] = useState('')
	const [notice, setNotice] = useState('')
	const [savingConfiguration, setSavingConfiguration] = useState(false)
	const [creatingAdmin, setCreatingAdmin] = useState(false)

	useEffect(() => {
		setConfiguration(initialConfiguration())
		fetch('/api/initialization/status')
			.then(async (response) => {
				if (!response.ok) {
					throw new Error(await responseError(response))
				}
				return response.json() as Promise<InitializationStatus>
			})
			.then(setStatus)
			.catch((err: unknown) => setError(err instanceof Error ? err.message : '无法读取初始化状态'))
	}, [])

	function setConfigurationField<Key extends keyof LocalConfiguration>(key: Key, value: LocalConfiguration[Key]) {
		setConfiguration((current) => (current ? { ...current, [key]: value } : current))
	}

	async function saveConfiguration(event: FormEvent) {
		event.preventDefault()
		if (!configuration) {
			return
		}
		setSavingConfiguration(true)
		setError('')
		setNotice('')
		try {
			const response = await fetch('http://127.0.0.1:8790/configure', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(configuration)
			})
			if (!response.ok) {
				throw new Error(await responseError(response))
			}
			setNotice('本地配置已写入，Worker 正在重启。等待数秒后即可创建管理员账户。')
			window.setTimeout(() => window.location.reload(), 2_500)
		} catch (err) {
			setError(err instanceof Error ? err.message : '无法写入本地配置。请使用 pnpm dev:local 启动本地环境。')
		} finally {
			setSavingConfiguration(false)
		}
	}

	async function createAdmin(event: FormEvent) {
		event.preventDefault()
		if (!configuration) {
			return
		}
		if (password !== passwordConfirm) {
			setError('两次输入的管理员密码不一致')
			return
		}
		setCreatingAdmin(true)
		setError('')
		try {
			const response = await fetch('/api/initialization/admin', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ username, password, initializationSecret: configuration.initializationSecret })
			})
			if (!response.ok) {
				throw new Error(await responseError(response))
			}
			const result = (await response.json()) as { pairing: Pairing }
			setPairing(result.pairing)
			setStatus({ initialized: true })
			setNotice('管理员账户已创建。请使用管理员 App 扫描二维码完成配对。')
		} catch (err) {
			setError(err instanceof Error ? err.message : '创建管理员账户失败')
		} finally {
			setCreatingAdmin(false)
		}
	}

	return (
		<PageShell>
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
				<div>
					<h1 className="text-2xl font-semibold">系统初始化</h1>
					<p className="mt-1 text-sm text-muted-foreground">仅首次运行时创建管理员账户与管理员 App 配对二维码。</p>
				</div>
				{error ? <Banner tone="danger">{error}</Banner> : null}
				{notice ? <Banner tone="success">{notice}</Banner> : null}

				{configuration ? (
					<Card>
						<h2 className="text-base font-semibold">本地运行配置</h2>
						<p className="mt-1 text-sm text-muted-foreground">
							此表单只会请求本机回环地址的开发辅助服务，生产环境请通过 Wrangler Secret 配置。
						</p>
						<form className="mt-5 flex flex-col gap-5" onSubmit={saveConfiguration}>
							<div className="grid gap-5 sm:grid-cols-2">
								<Field label="网页 Origin">
									<Input
										value={configuration.appOrigin}
										onChange={(event) => setConfigurationField('appOrigin', event.target.value)}
										required
									/>
								</Field>
								<Field label="公开站点 Origin">
									<Input
										value={configuration.appPublicOrigin}
										onChange={(event) => setConfigurationField('appPublicOrigin', event.target.value)}
										required
									/>
								</Field>
								<Field label="商品名称">
									<Input
										value={configuration.productName}
										onChange={(event) => setConfigurationField('productName', event.target.value)}
										required
									/>
								</Field>
								<Field label="价格（分）">
									<Input
										value={configuration.payAmountCents}
										inputMode="numeric"
										onChange={(event) => setConfigurationField('payAmountCents', event.target.value)}
										required
									/>
								</Field>
								<Field label="Turnstile 服务端密钥">
									<Input
										value={configuration.turnstileSecret}
										onChange={(event) => setConfigurationField('turnstileSecret', event.target.value)}
										required
									/>
								</Field>
								<Field label="Turnstile Site Key">
									<Input
										value={configuration.turnstileSiteKey}
										onChange={(event) => setConfigurationField('turnstileSiteKey', event.target.value)}
									/>
								</Field>
							</div>
							<Field label="微信收款码内容">
								<textarea
									className="min-h-24 w-full rounded-xl border border-border bg-background px-3 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
									value={configuration.wechatQrPayload}
									onChange={(event) => setConfigurationField('wechatQrPayload', event.target.value)}
									required
								/>
							</Field>
							<details className="text-sm">
								<summary className="cursor-pointer font-medium">查看或重新生成安全密钥</summary>
								<div className="mt-4 grid gap-4">
									{(
										[
											['cookieSigningKey', 'Cookie 签名密钥'],
											['devicePepper', '设备 Pepper'],
											['sessionPepper', '会话 Pepper'],
											['fingerprintPepper', '指纹 Pepper'],
											['accessKeyPepper', '访问密钥 Pepper'],
											['initializationSecret', '初始化密钥']
										] as Array<[keyof LocalConfiguration, string]>
									).map(([key, label]) => (
										<Field key={key} label={label}>
											<Input
												value={configuration[key]}
												onChange={(event) => setConfigurationField(key, event.target.value)}
												required
											/>
										</Field>
									))}
								</div>
							</details>
							<Button type="submit" disabled={savingConfiguration}>
								{savingConfiguration ? '正在保存并重启…' : '保存本地配置并重启 Worker'}
							</Button>
						</form>
					</Card>
				) : null}

				{status?.initialized ? (
					pairing ? (
						<Card className="flex flex-col items-center gap-4 text-center">
							<h2 className="text-base font-semibold">扫描管理员 App 配对二维码</h2>
							<QrCode
								payload={pairing.pairingUri}
								label="管理员 App 配对二维码"
								caption="请使用 React Native 管理员 App 扫描；二维码仅可使用一次。"
							/>
							<p className="text-sm text-muted-foreground">有效至 {new Date(pairing.expiresAt).toLocaleString()}。</p>
						</Card>
					) : (
						<Card>
							<Banner tone="success">系统已初始化。管理员网页访问仅能从已配对的管理员 App 发起。</Banner>
						</Card>
					)
				) : status ? (
					<Card>
						<h2 className="text-base font-semibold">创建管理员账户</h2>
						<form className="mt-5 flex flex-col gap-5" onSubmit={createAdmin}>
							<Field label="管理员用户名">
								<Input
									value={username}
									onChange={(event) => setUsername(event.target.value)}
									autoComplete="username"
									required
								/>
							</Field>
							<Field label="管理员密码" hint="12 到 128 个字符，仅用于管理员账户凭据，不可通过网页直接登录。">
								<Input
									type="password"
									value={password}
									onChange={(event) => setPassword(event.target.value)}
									autoComplete="new-password"
									required
								/>
							</Field>
							<Field label="确认管理员密码">
								<Input
									type="password"
									value={passwordConfirm}
									onChange={(event) => setPasswordConfirm(event.target.value)}
									autoComplete="new-password"
									required
								/>
							</Field>
							<Button type="submit" disabled={creatingAdmin}>
								{creatingAdmin ? '正在创建…' : '创建管理员账户并生成配对二维码'}
							</Button>
						</form>
					</Card>
				) : null}
			</div>
		</PageShell>
	)
}
