import { Banner, Card, PageShell } from '@/components/ui'

export default function AdminLoginPage() {
	return (
		<PageShell>
			<Card className="mx-auto w-full max-w-md">
				<h1 className="text-2xl font-semibold">管理员面板</h1>
				<div className="mt-4">
					<Banner tone="info">网页不接受管理员密码登录。请在 React Native 管理员 App 中获取一次性访问链接。</Banner>
				</div>
				<p className="mt-5 text-sm text-muted-foreground">首次部署请先完成系统初始化并扫描管理员 App 配对二维码。</p>
			</Card>
		</PageShell>
	)
}
