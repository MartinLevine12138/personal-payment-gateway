'use client'

import {
	type ButtonHTMLAttributes,
	Children,
	type InputHTMLAttributes,
	type ReactElement,
	type ReactNode,
	cloneElement,
	isValidElement,
	useId
} from 'react'

export function PageShell({ children }: { children: ReactNode }) {
	return (
		<div className="flex flex-1 flex-col">
			<header className="border-b border-border bg-card">
				<div className="mx-auto flex w-full max-w-5xl items-center justify-between px-4 py-4 sm:px-6">
					<a href="/" className="text-sm font-semibold tracking-tight text-foreground">
						个人收款授权
					</a>
					<nav className="flex items-center gap-4 text-sm text-muted-foreground">
						<a
							className="rounded-md px-2 py-2 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
							href="/admin/qq-bot">
							QQ Bot
						</a>
						<a
							className="rounded-md px-2 py-2 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
							href="/admin/settings">
							系统配置
						</a>
						<a
							className="rounded-md px-2 py-2 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
							href="/admin/orders">
							管理后台
						</a>
					</nav>
				</div>
			</header>
			<main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-4 py-8 sm:px-6 sm:py-12">{children}</main>
		</div>
	)
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
	return (
		<section className={`rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8 ${className}`}>
			{children}
		</section>
	)
}

export function Banner({
	tone = 'info',
	children
}: {
	tone?: 'info' | 'warning' | 'danger' | 'success'
	children: ReactNode
}) {
	const tones = {
		info: 'bg-muted text-foreground',
		warning: 'bg-amber-50 text-amber-950',
		danger: 'bg-red-50 text-red-900',
		success: 'bg-teal-50 text-teal-950'
	}
	return <div className={`rounded-xl px-4 py-3 text-sm leading-6 ${tones[tone]}`}>{children}</div>
}

export function Field({
	label,
	hint,
	error,
	children
}: {
	label: string
	hint?: string
	error?: string
	children: ReactNode
}) {
	const id = useId()
	const control = Children.map(children, (child) => {
		if (isValidElement(child)) {
			return cloneElement(child as ReactElement<{ id?: string }>, { id })
		}
		return child
	})
	return (
		<div className="flex flex-col gap-2">
			<label htmlFor={id} className="text-sm font-medium text-foreground">
				{label}
			</label>
			{control}
			{hint ? <span className="text-sm text-muted-foreground">{hint}</span> : null}
			{error ? <span className="text-sm text-destructive">{error}</span> : null}
		</div>
	)
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
	return (
		<input
			{...props}
			className={`min-h-11 w-full rounded-xl border border-border bg-background px-3 text-base text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 ${props.className ?? ''}`}
		/>
	)
}

export function Button({
	variant = 'primary',
	className = '',
	...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'ghost' }) {
	const variants = {
		primary: 'bg-primary text-primary-foreground hover:bg-teal-800',
		secondary: 'border border-border bg-card text-foreground hover:bg-muted',
		danger: 'bg-destructive text-white hover:bg-red-800',
		ghost: 'text-foreground hover:bg-muted'
	}
	return (
		<button
			{...props}
			className={`inline-flex min-h-11 cursor-pointer items-center justify-center rounded-xl px-4 text-sm font-medium transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 ${variants[variant]} ${className}`}
		/>
	)
}
