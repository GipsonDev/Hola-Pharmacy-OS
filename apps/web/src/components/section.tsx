import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { useT } from '../i18n/index.ts'
import { useLabels } from '../lib/labels.ts'
import { cn } from '../lib/utils.ts'
import { Button } from './ui/button.tsx'
import { Alert } from './ui/card.tsx'
import { Field } from './ui/field.tsx'

/** A titled block of a page (the prototype's white card with a thin border). */
export function Section({ title, intro, actions, children, className }: { title: string; intro?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className={cn('rounded-xl border bg-card px-5 py-4 shadow-[0_2px_3px_#173c2d02]', className)}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id={id} className="text-base font-semibold">
            {title}
          </h2>
          {intro ? <p className="mt-0.5 text-xs text-muted-foreground">{intro}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  )
}

export const tableClass = 'w-full text-left text-sm [&_th]:py-2 [&_th]:pr-3 [&_th]:text-xs [&_th]:font-medium [&_th]:text-muted-foreground [&_td]:border-t [&_td]:py-2 [&_td]:pr-3 [&_td]:align-top'

/** A table that scrolls sideways on narrow screens instead of squeezing its columns. */
export function Table({ children }: { children: ReactNode }) {
  return (
    <div className="-mx-1 overflow-x-auto px-1">
      <table className={tableClass}>{children}</table>
    </div>
  )
}

export function Empty() {
  const t = useT()
  return <p className="text-sm text-muted-foreground">{t('common.empty')}</p>
}

export function ErrorAlert({ error }: { error: unknown }) {
  const labels = useLabels()
  return error ? <Alert>{labels.error(error)}</Alert> : null
}

export const onSubmit = (run: () => void) => (e: FormEvent) => {
  e.preventDefault()
  run()
}

/**
 * A change that reloads what it affects. Queries listed in `refresh` are reloaded after success, so the
 * screen always shows what the API now holds rather than a guess.
 */
export function useChange<A, R>(run: (a: A) => Promise<R>, refresh: QueryKey[], onDone?: (r: R) => void) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: run,
    onSuccess: async (r) => {
      await Promise.all(refresh.map((queryKey) => queryClient.invalidateQueries({ queryKey })))
      onDone?.(r)
    },
  })
}

/** Asks for the reason an action needs (kept in the audit log), then runs it. */
export function ReasonForm({ id, label, note, onConfirm, onCancel, pending, error, disabled = false }: {
  id: string
  label: string
  note?: string
  onConfirm: (reason: string) => void
  onCancel: () => void
  pending: boolean
  error: unknown
  /** The record changed since the form opened: show why, and do not send. */
  disabled?: boolean
}) {
  const t = useT()
  const [reason, setReason] = useState('')
  return (
    <form className="mt-3 grid gap-3 rounded-lg border border-input p-3" onSubmit={onSubmit(() => onConfirm(reason.trim()))}>
      {note ? <p className="text-sm">{note}</p> : null}
      <ErrorAlert error={error} />
      <Field id={id} label={t('common.reason')} hint={t('common.reasonHint')} required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="flex gap-2">
        <Button type="submit" disabled={disabled || pending || reason.trim().length < 3}>
          {label}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  )
}
