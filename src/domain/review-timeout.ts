import { REVIEW_REQUIRED_BATCH, productConfig } from '@/lib/config'
import type { WorkerBindings } from '@/types/env'

export async function markReviewRequired(env: WorkerBindings, limit = REVIEW_REQUIRED_BATCH): Promise<number> {
	const now = Date.now()
	const threshold = now - (await productConfig(env)).reviewTtlMs
	const result = await env.DB.prepare(
		`UPDATE orders
     SET status = 'REVIEW_REQUIRED'
     WHERE id IN (
       SELECT id FROM orders
       WHERE status = 'AWAITING_REVIEW' AND submitted_at IS NOT NULL AND submitted_at < ?
       ORDER BY submitted_at ASC
       LIMIT ?
     )`
	)
		.bind(threshold, limit)
		.run()
	return result.meta.changes ?? 0
}
