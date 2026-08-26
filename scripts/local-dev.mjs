import { spawn, spawnSync } from 'node:child_process'
import { chmod, rename, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const configPath = join(root, '.dev.vars')
const temporaryConfigPath = join(root, '.dev.vars.local-write')
const localOrigins = Array.from({ length: 11 }, (_, index) => `http://127.0.0.1:${3000 + index}`)
let worker = null
let next = null

function start(command, args) {
	return spawn(command, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' })
}

function delay(milliseconds) {
	return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function openBrowser(url) {
	const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open'
	const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
	const browser = spawn(command, args, { detached: true, stdio: 'ignore', shell: false })
	browser.unref()
}

async function findInitializationStatus() {
	for (const origin of localOrigins) {
		try {
			const response = await fetch(`${origin}/api/initialization/status`)
			if (!response.ok) {
				continue
			}
			const body = await response.json()
			if (body && typeof body === 'object' && typeof body.initialized === 'boolean') {
				return { initialized: body.initialized, origin: origin.replace('127.0.0.1', 'localhost') }
			}
		} catch {
			// Next.js and the Worker may not be ready yet.
		}
	}
	return null
}

async function openSetupWhenNeeded() {
	for (let attempt = 0; attempt < 40; attempt += 1) {
		const status = await findInitializationStatus()
		if (status) {
			if (!status.initialized) {
				const setupUrl = `${status.origin}/setup`
				console.log(`System is not initialized. Opening ${setupUrl}`)
				openBrowser(setupUrl)
			}
			return
		}
		await delay(500)
	}
	console.warn(
		'Unable to read local initialization status. Open http://localhost:3000/setup after the dev servers are ready.'
	)
}

function startWorker() {
	worker = start('pnpm', ['dev:worker'])
	worker.once('exit', () => {
		worker = null
	})
}

async function restartWorker() {
	if (worker) {
		await new Promise((resolve) => {
			worker.once('exit', resolve)
			worker.kill('SIGTERM')
		})
	}
	startWorker()
}

function json(response, status, body, origin) {
	response.writeHead(status, {
		'content-type': 'application/json; charset=utf-8',
		'cache-control': 'no-store',
		'access-control-allow-origin': origin,
		'access-control-allow-methods': 'POST, OPTIONS',
		'access-control-allow-headers': 'content-type'
	})
	response.end(JSON.stringify(body))
}

function isLoopbackOrigin(value) {
	try {
		const url = new URL(value)
		if (url.protocol !== 'http:' && url.protocol !== 'https:') {
			return false
		}
		return url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
	} catch {
		return false
	}
}

function stringField(body, key, maxLength = 4_096) {
	const value = body[key]
	if (typeof value !== 'string' || value.length === 0 || value.length > maxLength || /[\r\n]/.test(value)) {
		throw new Error(`${key} 无效`)
	}
	return value.trim()
}

function originField(body, key) {
	const value = stringField(body, key, 256)
	const url = new URL(value)
	if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== value) {
		throw new Error(`${key} 必须为不带路径的 Origin`)
	}
	return value
}

function asConfiguration(body) {
	const appOrigin = originField(body, 'appOrigin')
	const appPublicOrigin = originField(body, 'appPublicOrigin')
	const payAmountCents = stringField(body, 'payAmountCents', 10)
	if (!/^\d{1,8}$/.test(payAmountCents) || Number(payAmountCents) < 1) {
		throw new Error('payAmountCents 必须为正整数')
	}
	const keys = {
		COOKIE_SIGNING_KEY: stringField(body, 'cookieSigningKey', 512),
		DEVICE_PEPPER: stringField(body, 'devicePepper', 512),
		SESSION_PEPPER: stringField(body, 'sessionPepper', 512),
		FINGERPRINT_PEPPER: stringField(body, 'fingerprintPepper', 512),
		ACCESS_KEY_PEPPER: stringField(body, 'accessKeyPepper', 512),
		INITIALIZATION_SECRET: stringField(body, 'initializationSecret', 512),
		TURNSTILE_SECRET: stringField(body, 'turnstileSecret', 4_096),
		TURNSTILE_SITE_KEY: typeof body.turnstileSiteKey === 'string' ? body.turnstileSiteKey.trim() : '',
		WECHAT_QR_PAYLOAD: stringField(body, 'wechatQrPayload', 4_096),
		WECHAT_QR_CONFIG_ID: 'wechat-primary',
		APP_ORIGIN: `${appOrigin},http://localhost:3000,http://127.0.0.1:3000`,
		APP_PUBLIC_ORIGIN: appPublicOrigin,
		PRODUCT_CODE: 'bootloader-unlock',
		PRODUCT_NAME: stringField(body, 'productName', 80),
		PAY_AMOUNT_CENTS: payAmountCents,
		ORDER_TTL_MS: '900000',
		REVIEW_TTL_MS: '1800000',
		NEW_ORDERS_ENABLED: 'true',
		PBKDF2_ITERATIONS: '60000',
		MAX_ACTIVE_DEVICES: '2',
		CAPACITY_MODE: 'normal',
		QQ_BOT_APP_ID: '',
		QQ_BOT_CLIENT_SECRET: '',
		QQ_BOT_WEBHOOK_SECRET: ''
	}
	return `${Object.entries(keys)
		.map(([key, value]) => `${key}=${value}`)
		.join('\n')}\n`
}

const server = createServer(async (request, response) => {
	const origin = request.headers.origin
	if (!origin || !isLoopbackOrigin(origin)) {
		response.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
		response.end(JSON.stringify({ error: { message: '来源不被允许' } }))
		return
	}
	if (request.method === 'OPTIONS') {
		json(response, 204, {}, origin)
		return
	}
	if (
		request.method !== 'POST' ||
		request.url !== '/configure' ||
		request.headers['content-type']?.split(';')[0] !== 'application/json'
	) {
		json(response, 404, { error: { message: '接口不存在' } }, origin)
		return
	}
	let raw = ''
	for await (const chunk of request) {
		raw += chunk
		if (raw.length > 16_384) {
			json(response, 413, { error: { message: '配置过大' } }, origin)
			return
		}
	}
	try {
		const content = asConfiguration(JSON.parse(raw))
		await writeFile(temporaryConfigPath, content, { mode: 0o600 })
		await chmod(temporaryConfigPath, 0o600)
		await rename(temporaryConfigPath, configPath)
		json(response, 200, { ok: true }, origin)
		void restartWorker()
	} catch (error) {
		json(response, 400, { error: { message: error instanceof Error ? error.message : '配置无效' } }, origin)
	}
})

const migrated = spawnSync('pnpm', ['dev:db'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' })
if (migrated.status !== 0) {
	process.exit(migrated.status ?? 1)
}

server.listen(8790, '127.0.0.1', () => {
	console.log('Local setup service ready on http://127.0.0.1:8790')
})
startWorker()
next = start('pnpm', ['dev'])
void openSetupWhenNeeded()

function shutdown() {
	server.close()
	worker?.kill('SIGTERM')
	next?.kill('SIGTERM')
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
