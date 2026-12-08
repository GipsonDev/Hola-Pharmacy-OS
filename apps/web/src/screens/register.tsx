import { OBLIGATION_KINDS, type ObligationKind } from '@hola/domain'
import type { ObligationState } from '@hola/rules'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Empty, ErrorAlert, onSubmit, Section, Table, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Field, SelectField } from '../components/ui/field.tsx'
import { Input } from '../components/ui/input.tsx'
import { useT } from '../i18n/index.ts'
import { darTime, useLabels } from '../lib/labels.ts'
import { org, type Obligation, type Premises } from '../lib/org.ts'

const tone = (s: ObligationState) => (s === 'Overdue' ? 'bad' : s === 'Due soon' ? 'warn' : s === 'Done' ? 'good' : 'neutral')

function ObligationRow({ obligation }: { obligation: Obligation }) {
  const t = useT()
  const labels = useLabels()
  const [completing, setCompleting] = useState(false)
  const [note, setNote] = useState('')
  const complete = useChange(() => org.completeObligation(obligation.id, note), [['register', obligation.premisesId]], () => setCompleting(false))
  return (
    <tr>
      <td>{labels.obligationKind(obligation.kind)}</td>
      <td>
        {obligation.title}
        {obligation.note ? <p className="text-xs text-muted-foreground">{obligation.note}</p> : null}
      </td>
      <td className="whitespace-nowrap">{obligation.dueOn}</td>
      <td>
        <Badge tone={tone(obligation.state)}>{t(`register.states.${obligation.state}`)}</Badge>
        {obligation.completedAt ? <p className="text-xs text-muted-foreground">{t('register.completedAt', { when: darTime(obligation.completedAt) })}</p> : null}
      </td>
      <td>
        {obligation.status === 'Open' && !completing ? (
          <Button size="sm" variant="ghost" onClick={() => setCompleting(true)}>
            {t('register.complete')}
          </Button>
        ) : null}
        {completing ? (
          <form className="grid gap-2" onSubmit={onSubmit(() => complete.mutate(undefined))}>
            <Input aria-label={`${t('register.note')} (${t('common.optional')})`} placeholder={`${t('register.note')} (${t('common.optional')})`} className="h-8 w-48" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="flex gap-2">
              <Button size="sm" type="submit" disabled={complete.isPending}>
                {t('register.complete')}
              </Button>
              <Button size="sm" type="button" variant="outline" onClick={() => setCompleting(false)}>
                {t('common.cancel')}
              </Button>
            </div>
            <ErrorAlert error={complete.error} />
          </form>
        ) : null}
      </td>
    </tr>
  )
}

function AddObligation({ premisesId, onDone }: { premisesId: string; onDone: () => void }) {
  const t = useT()
  const labels = useLabels()
  const [kind, setKind] = useState<ObligationKind>('Inspection')
  const [title, setTitle] = useState('')
  const [dueOn, setDueOn] = useState('')
  const add = useChange(() => org.addObligation(premisesId, { kind, title: title.trim(), dueOn }), [['register', premisesId]], onDone)
  return (
    <form className="mt-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-[1fr_2fr_1fr]" onSubmit={onSubmit(() => add.mutate(undefined))}>
      <SelectField id="ob-kind" label={t('register.kind')} value={kind} onChange={(e) => setKind(e.target.value as ObligationKind)}>
        {OBLIGATION_KINDS.map((k) => (
          <option key={k} value={k}>
            {labels.obligationKind(k)}
          </option>
        ))}
      </SelectField>
      <Field id="ob-title" label={t('register.titleField')} required maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} />
      <Field id="ob-due" label={t('register.dueOn')} type="date" required value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
      <div className="flex gap-2 sm:col-span-3">
        <Button type="submit" disabled={add.isPending}>
          {t('register.add')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
      <div className="sm:col-span-3">
        <ErrorAlert error={add.error} />
      </div>
    </form>
  )
}

/** The premises' Compliance Register: automatic expiry reminders, and the obligations recorded by hand. */
export function RegisterSection({ premises }: { premises: Premises }) {
  const t = useT()
  const labels = useLabels()
  const register = useQuery({ queryKey: ['register', premises.id], queryFn: () => org.register(premises.id) })
  const [adding, setAdding] = useState(false)
  const data = register.data
  return (
    <Section
      title={t('register.title')}
      intro={t('register.intro')}
      actions={
        !adding ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            {t('register.add')}
          </Button>
        ) : null
      }
    >
      {register.isPending ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
      <ErrorAlert error={register.error} />
      {data ? (
        <div className="grid gap-4">
          <div>
            <h3 className="mb-1 text-sm font-medium">{t('register.reminders')}</h3>
            {data.reminders.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('register.noReminders')}</p>
            ) : (
              <ul className="grid gap-1 text-sm">
                {data.reminders.map((r) => (
                  <li key={`${r.kind}-${r.source.type === 'licence' ? r.source.premisesId : r.source.credentialId}`} className="flex flex-wrap items-center gap-2">
                    <Badge tone={tone(r.state)}>{t(`register.states.${r.state}`)}</Badge>
                    <span>{r.source.type === 'licence' ? t('register.licenceReminder') : t('register.credentialReminder')}</span>
                    <span className="text-muted-foreground">
                      {t('register.dueOn')}: {r.dueOn}
                    </span>
                    <span className="sr-only">{labels.obligationKind(r.kind)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="mb-1 text-sm font-medium">{t('register.obligations')}</h3>
            {data.obligations.length === 0 ? (
              <Empty />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>{t('register.kind')}</th>
                    <th>{t('register.titleField')}</th>
                    <th>{t('register.dueOn')}</th>
                    <th>{t('register.state')}</th>
                    <th aria-hidden />
                  </tr>
                </thead>
                <tbody>
                  {data.obligations.map((o) => (
                    <ObligationRow key={o.id} obligation={o} />
                  ))}
                </tbody>
              </Table>
            )}
          </div>
        </div>
      ) : null}
      {adding ? <AddObligation premisesId={premises.id} onDone={() => setAdding(false)} /> : null}
    </Section>
  )
}
