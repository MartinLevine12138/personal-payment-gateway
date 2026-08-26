import type { Metadata } from 'next'
import { IBM_Plex_Sans } from 'next/font/google'

import './globals.css'

const plex = IBM_Plex_Sans({
	subsets: ['latin'],
	weight: ['400', '500', '600', '700'],
	display: 'swap'
})

export const metadata: Metadata = {
	title: '个人收款授权服务',
	description: '按 QQ 授权的人工核款服务，不是实时自动到账。'
}

export default function RootLayout({ children }: LayoutProps<'/'>) {
	return (
		<html lang="zh-CN" className={`h-full antialiased ${plex.className}`}>
			<body className="min-h-full flex flex-col bg-background text-foreground">{children}</body>
		</html>
	)
}
