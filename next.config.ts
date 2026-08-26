import type { NextConfig } from 'next'

const staticExport = process.env.STATIC_EXPORT === '1'

const nextConfig: NextConfig = {
	images: {
		unoptimized: true
	},
	...(staticExport
		? { output: 'export' as const }
		: {
				async rewrites() {
					const worker = process.env.WORKER_ORIGIN ?? 'http://127.0.0.1:8787'
					return [
						{ source: '/api/:path*', destination: `${worker}/api/:path*` },
						{ source: '/admin/entry', destination: `${worker}/admin/entry` },
						{ source: '/bootloader-unlock', destination: `${worker}/bootloader-unlock` },
						{ source: '/pay/:token', destination: '/pay' },
						{ source: '/order/:token', destination: '/order' }
					]
				}
			})
}

export default nextConfig
