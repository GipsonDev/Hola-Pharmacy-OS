import type * as React from 'react'
import { cn } from '../../lib/utils.ts'

export function Card({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card" className={cn('flex flex-col gap-6 rounded-xl border bg-card py-6 text-card-foreground shadow-sm', className)} {...props} />
}

export function CardHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-header" className={cn('grid gap-1.5 px-6', className)} {...props} />
}

export function CardTitle({ className, ...props }: React.ComponentProps<'h1'>) {
  return <h1 data-slot="card-title" className={cn('text-lg font-semibold leading-none', className)} {...props} />
}

export function CardDescription({ className, ...props }: React.ComponentProps<'p'>) {
  return <p data-slot="card-description" className={cn('text-sm text-muted-foreground', className)} {...props} />
}

export function CardContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-content" className={cn('px-6', className)} {...props} />
}

/** An error or notice announced to screen readers. */
export function Alert({ className, ...props }: React.ComponentProps<'div'>) {
  return <div role="alert" className={cn('rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive', className)} {...props} />
}
