import type { ComponentProps, ReactNode } from 'react'
import { cn } from '../../lib/utils.ts'
import { Input, Label, NativeSelect } from './input.tsx'

function Hint({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="text-xs text-muted-foreground">
      {children}
    </p>
  )
}

/** A labelled input, with an optional hint the input is described by. */
export function Field({ id, label, hint, className, ...input }: { id: string; label: string; hint?: string } & ComponentProps<typeof Input>) {
  return (
    <div className={cn('grid gap-2', className)}>
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
      {hint ? <Hint id={`${id}-hint`}>{hint}</Hint> : null}
    </div>
  )
}

export function SelectField({ id, label, hint, className, children, ...select }: { id: string; label: string; hint?: string } & ComponentProps<typeof NativeSelect>) {
  return (
    <div className={cn('grid gap-2', className)}>
      <Label htmlFor={id}>{label}</Label>
      <NativeSelect id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...select}>
        {children}
      </NativeSelect>
      {hint ? <Hint id={`${id}-hint`}>{hint}</Hint> : null}
    </div>
  )
}
