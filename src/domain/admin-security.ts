import { randomId } from '@/lib/bytes'
import { HttpError } from '@/lib/http'
import { isValidQq, maskQq } from '@/lib/qq'
import type { WorkerBindings } from '@/types/env'

export type AdminDevice = {
	id: string
	qqMasked: string
	status: string
	createdAt: number
	lastSeenAt: number
	revokedAt: number | null
}

export type AuditLog = {
	id: string
	actorType: string
	actorId: string
	action: string
	orderId: string | null
	metadata: string
	createdAt: number
}

export async function listBuyerDevices(env: WorkerBindings, qq?: string): Promise<AdminDevice[]> {
	const normalized = qq?.trim()
	if (normalized && !isValidQq(normalized)) {
		throw new HttpError(400, 'VALIDATION', 'QQ 号格式不正确')
	}
	const result = await env.DB.prepare(
		`SELECT id, qq, status, created_at, last_seen_at, revoked_at
     FROM devices ${normalized ? 'WHERE qq = ?' : ''}
     ORDER BY last_seen_at DESC LIMIT 100`
	)
		.bind(...(normalized ? [normalized] : []))
		.all<{
			id: string
			qq: string
			status: string
			created_at: number
			last_seen_at: number
			revoked_at: number | null
		}>()
	return (result.results ?? []).map((device) => ({
		id: device.id,
		qqMasked: maskQq(device.qq),
		status: device.status,
		createdAt: device.created_at,
		lastSeenAt: device.last_seen_at,
		revokedAt: device.revoked_at
	}))
}

export async function revokeBuyerDevice(env: WorkerBindings, deviceId: string, adminId: string): Promise<void> {
	if (!/^dev_[a-f0-9]{32}$/.test(deviceId)) {
		throw new HttpError(404, 'NOT_FOUND', '设备不存在')
	}
	const now = Date.now()
	const result = await env.DB.batch([
		env.DB.prepare(`UPDATE devices SET status = 'REVOKED', revoked_at = ? WHERE id = ? AND status = 'ACTIVE'`).bind(
			now,
			deviceId
		),
		env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL').bind(now, deviceId),
		env.DB.prepare(
			`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
       SELECT ?, 'admin', ?, 'device.revoke', NULL, ?, ?
       WHERE EXISTS (SELECT 1 FROM devices WHERE id = ? AND status = 'REVOKED')`
		).bind(randomId('aud'), adminId, JSON.stringify({ deviceId }), now, deviceId)
	])
	if ((result[0]?.meta.changes ?? 0) !== 1) {
		throw new HttpError(409, 'DEVICE_NOT_ACTIVE', '设备不存在或已被撤销')
	}
}

export async function exportAuditLogs(env: WorkerBindings, limit = 1_000): Promise<AuditLog[]> {
	const result = await env.DB.prepare(
		`SELECT id, actor_type, actor_id, action, order_id, metadata_json, created_at
     FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT ?`
	)
		.bind(Math.min(Math.max(limit, 1), 1_000))
		.all<{
			id: string
			actor_type: string
			actor_id: string
			action: string
			order_id: string | null
			metadata_json: string
			created_at: number
		}>()
	return (result.results ?? []).map((entry) => ({
		id: entry.id,
		actorType: entry.actor_type,
		actorId: entry.actor_id,
		action: entry.action,
		orderId: entry.order_id,
		metadata: entry.metadata_json,
		createdAt: entry.created_at
	}))
}

export async function runSessionRotationDrill(env: WorkerBindings, adminId: string): Promise<void> {
	const now = Date.now()
	await env.DB.batch([
		env.DB.prepare(
			`UPDATE system_state
       SET buyer_session_epoch = buyer_session_epoch + 1,
           admin_session_epoch = admin_session_epoch + 1,
           key_rotation_at = ?
       WHERE id = 1`
		).bind(now),
		env.DB.prepare(
			`INSERT INTO audit_logs (id, actor_type, actor_id, action, order_id, metadata_json, created_at)
       VALUES (?, 'admin', ?, 'security.session_rotation_drill', NULL, '{}', ?)`
		).bind(randomId('aud'), adminId, now)
	])
}
