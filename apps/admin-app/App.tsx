import { CameraView, useCameraPermissions } from 'expo-camera'
import Constants from 'expo-constants'
import * as Linking from 'expo-linking'
import * as Notifications from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import { useCallback, useEffect, useState } from 'react'
import {
	ActivityIndicator,
	Alert,
	AppState,
	Button,
	Platform,
	Pressable,
	SafeAreaView,
	ScrollView,
	StatusBar,
	StyleSheet,
	Text,
	TextInput,
	View
} from 'react-native'

const CREDENTIAL_KEY = 'payment-admin-app-device'

Notifications.setNotificationHandler({
	handleNotification: async () => ({
		shouldShowBanner: true,
		shouldShowList: true,
		shouldPlaySound: true,
		shouldSetBadge: false
	})
})

type DeviceCredential = {
	apiOrigin: string
	deviceSecret: string
}

type PairResponse = {
	deviceSecret: string
}

type PanelLink = {
	url: string
	expiresAt: number
}

type Order = {
	id: string
	qqMasked: string
	payAmountCents: number
	paymentMemo: string
	status: 'AWAITING_REVIEW' | 'REVIEW_REQUIRED'
	submittedAt: number | null
}

function parsePairing(value: string): { apiOrigin: string; token: string } | null {
	try {
		const url = new URL(value)
		const apiOrigin = url.searchParams.get('api')
		const token = url.searchParams.get('token')
		if (url.protocol !== 'payment-admin:' || url.hostname !== 'pair' || !apiOrigin || !token) {
			return null
		}
		const api = new URL(apiOrigin)
		if (
			(api.protocol !== 'https:' && api.protocol !== 'http:') ||
			api.origin !== apiOrigin ||
			!/^[A-Za-z0-9_-]{43}$/.test(token)
		) {
			return null
		}
		return { apiOrigin, token }
	} catch {
		return null
	}
}

function formatCny(cents: number): string {
	return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(cents / 100)
}

async function callApi<T>(credential: DeviceCredential, path: string, init: RequestInit = {}): Promise<T> {
	const headers = new Headers(init.headers)
	headers.set('authorization', `Bearer ${credential.deviceSecret}`)
	if (init.body && !headers.has('content-type')) {
		headers.set('content-type', 'application/json')
	}
	const response = await fetch(`${credential.apiOrigin}${path}`, { ...init, headers })
	const body = (await response.json().catch(() => null)) as T | { error?: { message?: string } } | null
	if (!response.ok) {
		const message = body && typeof body === 'object' && 'error' in body ? body.error?.message : undefined
		throw new Error(message || '请求失败')
	}
	return body as T
}

export default function App() {
	const [permission, requestPermission] = useCameraPermissions()
	const [credential, setCredential] = useState<DeviceCredential | null>(null)
	const [manualPairing, setManualPairing] = useState('')
	const [username, setUsername] = useState('')
	const [password, setPassword] = useState('')
	const [scannerVisible, setScannerVisible] = useState(false)
	const [orders, setOrders] = useState<Order[]>([])
	const [loading, setLoading] = useState(true)
	const [busy, setBusy] = useState(false)
	const [pushStatus, setPushStatus] = useState('尚未注册推送')

	const loadOrders = useCallback(async (activeCredential: DeviceCredential) => {
		const response = await callApi<{ items: Order[] }>(activeCredential, '/api/admin-app/orders')
		setOrders(response.items)
	}, [])

	const registerPush = useCallback(async (activeCredential: DeviceCredential) => {
		try {
			const existing = await Notifications.getPermissionsAsync()
			const permissionResult = existing.granted ? existing : await Notifications.requestPermissionsAsync()
			if (!permissionResult.granted) {
				setPushStatus('通知权限未授予')
				return
			}
			const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined
			if (!projectId || projectId === 'REPLACE_WITH_EAS_PROJECT_ID') {
				setPushStatus('请在 app.json 配置 EAS projectId 后启用推送')
				return
			}
			const expoPushToken = (await Notifications.getExpoPushTokenAsync({ projectId })).data
			await callApi(activeCredential, '/api/admin-app/push-token', {
				method: 'POST',
				body: JSON.stringify({ expoPushToken })
			})
			setPushStatus('订单推送已启用')
		} catch (error) {
			setPushStatus(error instanceof Error ? error.message : '推送注册失败')
		}
	}, [])

	useEffect(() => {
		SecureStore.getItemAsync(CREDENTIAL_KEY)
			.then(async (stored) => {
				if (!stored) {
					return
				}
				const value = JSON.parse(stored) as DeviceCredential
				if (!value.apiOrigin || !value.deviceSecret) {
					throw new Error('管理员 App 凭据无效')
				}
				setCredential(value)
				await Promise.all([loadOrders(value), registerPush(value)])
			})
			.catch(() => SecureStore.deleteItemAsync(CREDENTIAL_KEY))
			.finally(() => setLoading(false))
	}, [loadOrders, registerPush])

	useEffect(() => {
		const responseListener = Notifications.addNotificationResponseReceivedListener(() => {
			if (credential) {
				void loadOrders(credential)
			}
		})
		const foregroundListener = Notifications.addNotificationReceivedListener(() => {
			if (credential && AppState.currentState === 'active') {
				void loadOrders(credential)
			}
		})
		return () => {
			responseListener.remove()
			foregroundListener.remove()
		}
	}, [credential, loadOrders])

	async function pair(value: string) {
		const pairing = parsePairing(value)
		if (!pairing) {
			Alert.alert('二维码无效', '请扫描系统初始化后展示的管理员 App 配对二维码。')
			return
		}
		if (!username.trim() || !password) {
			Alert.alert('需要管理员凭据', '请输入初始化时创建的管理员用户名和密码。')
			return
		}
		setBusy(true)
		try {
			const response = await fetch(`${pairing.apiOrigin}/api/admin-app/pair`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					pairingToken: pairing.token,
					label: `${Platform.OS} 管理员 App`,
					username: username.trim(),
					password
				})
			})
			const body = (await response.json().catch(() => null)) as PairResponse | { error?: { message?: string } } | null
			if (!response.ok || !body || !('deviceSecret' in body)) {
				const message = body && typeof body === 'object' && 'error' in body ? body.error?.message : undefined
				throw new Error(message || '配对失败')
			}
			const nextCredential = { apiOrigin: pairing.apiOrigin, deviceSecret: body.deviceSecret }
			await SecureStore.setItemAsync(CREDENTIAL_KEY, JSON.stringify(nextCredential))
			setCredential(nextCredential)
			setScannerVisible(false)
			setManualPairing('')
			setUsername('')
			setPassword('')
			await Promise.all([loadOrders(nextCredential), registerPush(nextCredential)])
		} catch (error) {
			Alert.alert('配对失败', error instanceof Error ? error.message : '无法完成配对')
		} finally {
			setBusy(false)
		}
	}

	async function openPanel() {
		if (!credential) {
			return
		}
		setBusy(true)
		try {
			const link = await callApi<PanelLink>(credential, '/api/admin-app/panel-link', { method: 'POST', body: '{}' })
			await Linking.openURL(link.url)
		} catch (error) {
			Alert.alert('无法打开管理面板', error instanceof Error ? error.message : '请求失败')
		} finally {
			setBusy(false)
		}
	}

	async function refresh() {
		if (!credential) {
			return
		}
		setBusy(true)
		try {
			await Promise.all([loadOrders(credential), registerPush(credential)])
		} catch (error) {
			Alert.alert('刷新失败', error instanceof Error ? error.message : '请求失败')
		} finally {
			setBusy(false)
		}
	}

	async function unpair() {
		await SecureStore.deleteItemAsync(CREDENTIAL_KEY)
		setCredential(null)
		setOrders([])
		setPushStatus('尚未注册推送')
	}

	if (loading) {
		return (
			<SafeAreaView style={styles.center}>
				<ActivityIndicator size="large" color="#0f766e" />
			</SafeAreaView>
		)
	}

	return (
		<SafeAreaView style={styles.safeArea}>
			<StatusBar barStyle="dark-content" />
			<ScrollView contentContainerStyle={styles.container}>
				<View style={styles.header}>
					<Text style={styles.eyebrow}>授权管理</Text>
					<Text style={styles.title}>管理员 App</Text>
					<Text style={styles.subtitle}>扫描配对二维码并验证管理员身份后，使用一次性链接进入网页管理面板。</Text>
				</View>

				{!credential ? (
					<View style={styles.card}>
						<Text style={styles.cardTitle}>配对此设备</Text>
						<Text style={styles.body}>
							请使用初始化时创建的管理员账号验证，并扫描系统初始化页面展示的二维码。配对密钥只保存在本机安全存储中。
						</Text>
						<TextInput
							style={styles.input}
							value={username}
							autoCapitalize="none"
							autoCorrect={false}
							autoComplete="username"
							placeholder="管理员用户名"
							onChangeText={setUsername}
						/>
						<TextInput
							style={styles.input}
							value={password}
							autoCapitalize="none"
							autoCorrect={false}
							autoComplete="current-password"
							secureTextEntry
							placeholder="管理员密码"
							onChangeText={setPassword}
						/>
						{scannerVisible ? (
							<View style={styles.cameraFrame}>
								{permission?.granted ? (
									<CameraView
										style={styles.camera}
										facing="back"
										barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
										onBarcodeScanned={({ data }) => {
											if (!busy) {
												void pair(data)
											}
										}}
									/>
								) : (
									<Button title="允许相机权限" onPress={() => void requestPermission()} />
								)}
							</View>
						) : (
							<Pressable
								style={styles.primaryButton}
								disabled={busy || !username.trim() || !password}
								onPress={() => setScannerVisible(true)}>
								<Text style={styles.primaryButtonText}>扫描配对二维码</Text>
							</Pressable>
						)}
						<Text style={styles.divider}>或粘贴配对链接</Text>
						<TextInput
							style={styles.input}
							value={manualPairing}
							autoCapitalize="none"
							autoCorrect={false}
							placeholder="payment-admin://pair?..."
							onChangeText={setManualPairing}
						/>
						<Pressable
							style={styles.secondaryButton}
							disabled={busy || !manualPairing || !username.trim() || !password}
							onPress={() => void pair(manualPairing)}>
							<Text style={styles.secondaryButtonText}>{busy ? '正在配对…' : '使用链接配对'}</Text>
						</Pressable>
					</View>
				) : (
					<>
						<View style={styles.card}>
							<Text style={styles.cardTitle}>订单通知</Text>
							<Text style={styles.body}>{pushStatus}</Text>
							<View style={styles.buttonRow}>
								<Pressable style={styles.primaryButton} disabled={busy} onPress={() => void openPanel()}>
									<Text style={styles.primaryButtonText}>打开管理面板</Text>
								</Pressable>
								<Pressable style={styles.secondaryButton} disabled={busy} onPress={() => void refresh()}>
									<Text style={styles.secondaryButtonText}>刷新订单</Text>
								</Pressable>
							</View>
						</View>

						<View style={styles.sectionHeader}>
							<Text style={styles.sectionTitle}>待审核订单</Text>
							<Text style={styles.count}>{orders.length}</Text>
						</View>
						{orders.length === 0 ? (
							<View style={styles.card}>
								<Text style={styles.body}>当前没有待审核订单。</Text>
							</View>
						) : null}
						{orders.map((order) => (
							<View key={order.id} style={styles.orderCard}>
								<View>
									<Text style={styles.orderAmount}>{formatCny(order.payAmountCents)}</Text>
									<Text style={styles.orderMeta}>
										{order.qqMasked} · {order.status === 'REVIEW_REQUIRED' ? '超时待核' : '待审核'}
									</Text>
								</View>
								<Text style={styles.memo}>{order.paymentMemo}</Text>
							</View>
						))}
						<Pressable style={styles.linkButton} onPress={() => void unpair()}>
							<Text style={styles.linkButtonText}>移除此设备密钥</Text>
						</Pressable>
					</>
				)}
			</ScrollView>
		</SafeAreaView>
	)
}

const styles = StyleSheet.create({
	safeArea: { flex: 1, backgroundColor: '#f7f8fa' },
	center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#f7f8fa' },
	container: { padding: 20, gap: 16 },
	header: { paddingVertical: 12, gap: 6 },
	eyebrow: { color: '#0f766e', fontSize: 14, fontWeight: '700' },
	title: { color: '#0f172a', fontSize: 30, fontWeight: '700' },
	subtitle: { color: '#475569', fontSize: 15, lineHeight: 22 },
	card: { backgroundColor: '#fff', borderColor: '#e2e8f0', borderWidth: 1, borderRadius: 12, padding: 18, gap: 14 },
	cardTitle: { color: '#0f172a', fontSize: 17, fontWeight: '700' },
	body: { color: '#475569', fontSize: 15, lineHeight: 22 },
	cameraFrame: {
		overflow: 'hidden',
		borderRadius: 10,
		height: 280,
		backgroundColor: '#0f172a',
		justifyContent: 'center'
	},
	camera: { flex: 1 },
	input: {
		borderColor: '#cbd5e1',
		borderWidth: 1,
		borderRadius: 8,
		minHeight: 46,
		paddingHorizontal: 12,
		color: '#0f172a'
	},
	divider: { color: '#64748b', fontSize: 13, textAlign: 'center', marginTop: 4 },
	primaryButton: {
		minHeight: 46,
		alignItems: 'center',
		justifyContent: 'center',
		borderRadius: 8,
		backgroundColor: '#0f766e',
		paddingHorizontal: 16
	},
	primaryButtonText: { color: '#fff', fontSize: 15, fontWeight: '700' },
	secondaryButton: {
		minHeight: 46,
		alignItems: 'center',
		justifyContent: 'center',
		borderRadius: 8,
		borderWidth: 1,
		borderColor: '#cbd5e1',
		backgroundColor: '#fff',
		paddingHorizontal: 16
	},
	secondaryButtonText: { color: '#0f172a', fontSize: 15, fontWeight: '700' },
	buttonRow: { gap: 10 },
	sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
	sectionTitle: { color: '#0f172a', fontSize: 18, fontWeight: '700' },
	count: { color: '#0f766e', fontSize: 16, fontWeight: '700' },
	orderCard: {
		backgroundColor: '#fff',
		borderColor: '#e2e8f0',
		borderWidth: 1,
		borderRadius: 10,
		padding: 16,
		flexDirection: 'row',
		alignItems: 'center',
		justifyContent: 'space-between',
		gap: 16
	},
	orderAmount: { color: '#0f172a', fontSize: 19, fontWeight: '700' },
	orderMeta: { color: '#64748b', fontSize: 13, marginTop: 4 },
	memo: { color: '#0f766e', fontSize: 14, fontWeight: '700' },
	linkButton: { alignItems: 'center', paddingVertical: 12 },
	linkButtonText: { color: '#b91c1c', fontSize: 14, fontWeight: '600' }
})
