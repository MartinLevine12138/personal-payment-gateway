import type { OrderStatus } from '@/types/api'

export const STATUS_LABEL: Record<OrderStatus, string> = {
	PENDING_PAYMENT: '待付款',
	AWAITING_REVIEW: '待审核',
	REVIEW_REQUIRED: '超时待核',
	APPROVED: '已通过',
	REJECTED: '已拒绝',
	EXPIRED: '已过期'
}

export const TERMINAL_STATUSES: OrderStatus[] = ['APPROVED', 'REJECTED', 'EXPIRED']
