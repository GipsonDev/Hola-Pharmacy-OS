import type { AppRole } from '@hola/domain'
import { canManageAudit, canSeeStaff } from '@hola/rules'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { Empty, ErrorAlert, onSubmit, Section, Table, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Alert } from '../components/ui/card.tsx'
import { Field, SelectField } from '../components/ui/field.tsx'
import { useT } from '../i18n/index.ts'
import { actionKey, audit, AUDIT_ACTIONS, NO_FILTERS, type AuditEvent, type AuditFilters, type ChainReport } from '../lib/audit.ts'
import { darTime, useLabels } from '../lib/labels.ts'
import { people, PEOPLE_LIST } from '../lib/people.ts'
import { access, useMe, usePremises } from '../lib/premises.tsx'

const AUDIT = ['audit']
const shortHash = (h: string) => h.slice(0, 12)

function useActionLabel() {
  const t = useT()
  return (action: string) => t(actionKey(action), { defaultValue: action })
}

function Filters({ onApply, canFilterActor, staff }: { onApply: (f: AuditFilters) => void; canFilterActor: boolean; staff: Array<{ id: string; fullName: string }> }) {
  const t = useT()
  const actionLabel = useActionLabel()
  const { options } = usePremises()
  const [f, setF] = useState<AuditFilters>(NO_FILTERS)
  const set = (k: keyof AuditFilters) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  return (
    <form className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" onSubmit={onSubmit(() => onApply(f))}>
      {options.length ? (
        <SelectField id="af-premises" label={t('audit.premises')} value={f.premisesId} onChange={set('premisesId')}>
          <option value="">{t('audit.any')}</option>
          {options.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} · {p.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      {canFilterActor ? (
        <SelectField id="af-actor" label={t('audit.who')} value={f.actorUserId} onChange={set('actorUserId')}>
          <option value="">{t('audit.anyone')}</option>
          {staff.map((u) => (
            <option key={u.id} value={u.id}>
              {u.fullName}
            </option>
          ))}
        </SelectField>
      ) : null}
      <SelectField id="af-action" label={t('audit.action')} value={f.action} onChange={set('action')}>
        <option value="">{t('audit.any')}</option>
        {AUDIT_ACTIONS.map((a) => (
          <option key={a} value={a}>
            {actionLabel(a)}
          </option>
        ))}
      </SelectField>
      <Field id="af-entity" label={`${t('audit.entityId')} (${t('common.optional')})`} hint={t('audit.entityIdHint')} maxLength={100} value={f.entityId} onChange={set('entityId')} />
      <Field id="af-from" label={t('audit.from')} type="date" value={f.from} onChange={set('from')} />
      <Field id="af-to" label={t('audit.to')} type="date" min={f.from || undefined} value={f.to} onChange={set('to')} />
      <div className="flex items-end gap-2 sm:col-span-2">
        <Button type="submit">{t('audit.apply')}</Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setF(NO_FILTERS)
            onApply(NO_FILTERS)
          }}
        >
          {t('audit.clear')}
        </Button>
      </div>
    </form>
  )
}

function ReportView({ report }: { report: ChainReport }) {
  const t = useT()
  if (!report.ok)
    return (
      <Alert>
        {t('audit.broken', { position: report.brokenAt, reason: t(`audit.breakReason.${report.reason}`), length: report.length })}
      </Alert>
    )
  return (
    <div className="grid gap-1 rounded-lg border border-input p-3 text-sm">
      <p className="flex items-center gap-2 font-medium text-primary">
        <ShieldCheck aria-hidden className="size-4" />
        {t('audit.intact', { length: report.length })}
      </p>
      {report.head ? (
        <p className="text-xs">
          {t('audit.head', { position: report.head.position })} <code className="break-all">{report.head.hash}</code>
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">{t('audit.checkpoints', { count: report.checkpoints })}</p>
      {report.keyedFrom !== null && report.keyedFrom > 1 ? <p className="text-xs text-muted-foreground">{t('audit.keyedFrom', { position: report.keyedFrom })}</p> : null}
    </div>
  )
}

/** Verify the chain, record a checkpoint, export: an Owner or a System Administrator. Each is itself recorded. */
function ChainSection({ filters }: { filters: AuditFilters }) {
  const t = useT()
  const queryClient = useQueryClient()
  const [report, setReport] = useState<ChainReport | null>(null)
  const [checkpointAt, setCheckpointAt] = useState<number | null>(null)
  const verify = useChange(() => audit.verify(), [AUDIT], (r) => {
    setReport(r)
    setCheckpointAt(null)
  })
  const checkpoint = useChange(() => audit.checkpoint(), [AUDIT], (r) => {
    setReport(r.report)
    setCheckpointAt(r.checkpoint.position)
  })
  return (
    <Section title={t('audit.chainTitle')} intro={t('audit.chainIntro')}>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={verify.isPending} onClick={() => verify.mutate(undefined)}>
          {t('audit.verify')}
        </Button>
        <Button size="sm" variant="outline" disabled={checkpoint.isPending} onClick={() => checkpoint.mutate(undefined)}>
          {t('audit.checkpoint')}
        </Button>
        <a
          href={audit.csvUrl(filters)}
          download
          // The export records itself in the log: show that record once the download has had time to start.
          onClick={() => setTimeout(() => void queryClient.invalidateQueries({ queryKey: AUDIT }), 1500)}
          className="inline-flex h-8 items-center gap-1 rounded-md border border-input px-3 text-sm font-medium hover:bg-secondary"
        >
          <Download aria-hidden className="size-4" />
          {t('audit.export')}
        </a>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{t('audit.exportNote')}</p>
      <div className="mt-3 grid gap-2">
        {verify.isPending || checkpoint.isPending ? <p className="text-sm text-muted-foreground">{t('audit.checking')}</p> : null}
        <ErrorAlert error={verify.error ?? checkpoint.error} />
        {checkpointAt !== null ? <p className="text-sm font-medium">{t('audit.checkpointRecorded', { position: checkpointAt })}</p> : null}
        {report ? <ReportView report={report} /> : null}
      </div>
    </Section>
  )
}

function EventRow({ e, name, premisesLabel }: { e: AuditEvent; name: string | null; premisesLabel: string }) {
  const t = useT()
  const labels = useLabels()
  const actionLabel = useActionLabel()
  return (
    <tr>
      <td className="whitespace-nowrap">
        {darTime(e.occurredAt)}
        <span className="block text-xs text-muted-foreground">#{e.chainPosition}</span>
      </td>
      <td>
        {name ?? (e.actorUserId ? <span className="font-mono text-xs">{e.actorUserId.slice(0, 8)}</span> : '—')}
        {e.actorRole ? <span className="block text-xs text-muted-foreground">{labels.role(e.actorRole as AppRole)}</span> : null}
      </td>
      <td>
        {actionLabel(e.action)}
        {!e.keyed ? (
          <Badge tone="warn" className="ml-2">
            {t('audit.notKeyed')}
          </Badge>
        ) : null}
      </td>
      <td>{premisesLabel}</td>
      <td>
        <span className="text-xs text-muted-foreground">{t(`audit.entity.${e.entityType}`, { defaultValue: e.entityType })}</span>
        <span className="block font-mono text-xs" title={e.entityId}>
          {e.entityId.slice(0, 8)}
        </span>
      </td>
      <td>{e.reason ?? ''}</td>
      <td className="font-mono text-xs" title={e.recordHash}>
        {shortHash(e.recordHash)}
      </td>
    </tr>
  )
}

/** The audit log (AC-27): who did what and when, newest first, filtered; for an Owner or SysAdmin also verify, checkpoint and export. */
export function AuditLog() {
  const t = useT()
  const me = useMe()
  const staffAccess = access(me)
  const { options } = usePremises()
  const [filters, setFilters] = useState<AuditFilters>(NO_FILTERS)
  const canFilterActor = canSeeStaff(staffAccess)
  const staff = useQuery({ queryKey: PEOPLE_LIST, queryFn: people.list, enabled: canFilterActor })
  const names = new Map((staff.data ?? []).map((u) => [u.id, u.fullName]))
  const log = useInfiniteQuery({
    queryKey: [...AUDIT, filters],
    queryFn: ({ pageParam }) => audit.events(filters, pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  })
  const events = log.data?.pages.flatMap((p) => p.events) ?? []
  const premisesLabel = (id: string | null) => {
    if (!id) return '—'
    const p = options.find((o) => o.id === id)
    return p ? p.code : id.slice(0, 8)
  }
  return (
    <div className="grid gap-5">
      {canManageAudit(staffAccess) ? <ChainSection filters={filters} /> : null}
      <Section title={t('audit.eventsTitle')} intro={canManageAudit(staffAccess) ? t('audit.eventsIntro') : t('audit.eventsIntroPremises')}>
        <Filters onApply={setFilters} canFilterActor={canFilterActor} staff={staff.data ?? []} />
        <div className="mt-4">
          {log.isPending ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
          <ErrorAlert error={log.error} />
          {log.data && events.length === 0 ? <Empty /> : null}
          {events.length ? (
            <Table>
              <thead>
                <tr>
                  <th>{t('audit.when')}</th>
                  <th>{t('audit.who')}</th>
                  <th>{t('audit.action')}</th>
                  <th>{t('audit.premises')}</th>
                  <th>{t('audit.subject')}</th>
                  <th>{t('common.reason')}</th>
                  <th>{t('audit.hash')}</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <EventRow key={e.chainPosition} e={e} name={e.actorUserId ? (names.get(e.actorUserId) ?? null) : null} premisesLabel={premisesLabel(e.premisesId)} />
                ))}
              </tbody>
            </Table>
          ) : null}
          {log.hasNextPage ? (
            <div className="mt-3">
              <Button size="sm" variant="outline" disabled={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
                {t('audit.more')}
              </Button>
            </div>
          ) : null}
        </div>
      </Section>
    </div>
  )
}
