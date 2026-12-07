import { APP_ROLES, type AppRole } from '@hola/domain'
import { canAssignRole, canManageUser, earliestLastDay, locksPremises, previousDay, roleAssignmentProblem, type StaffAccess } from '@hola/rules'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { Empty, ErrorAlert, onSubmit, ReasonForm, Section, Table, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Alert } from '../components/ui/card.tsx'
import { Field, SelectField } from '../components/ui/field.tsx'
import { useT } from '../i18n/index.ts'
import { ApiError, type PremisesSummary } from '../lib/api.ts'
import { darToday, useLabels } from '../lib/labels.ts'
import { org, PREMISES_LIST } from '../lib/org.ts'
import { people, PEOPLE_LIST, personKeys, type Assignment, type Person } from '../lib/people.ts'
import { access, useMe, usePremises } from '../lib/premises.tsx'
import { CredentialsSection } from './credentials.tsx'

const STAFF_NUMBER = '[A-Za-z0-9][A-Za-z0-9\\-]{2,29}'
const MIN_PASSWORD = 10
const targetOf = (p: Person): StaffAccess => ({ userId: p.id, assignments: p.assignments })

/** Roles the caller can give, and for each, the premises it can be given at (null: the whole organization). */
function useRoleChoices() {
  const me = useMe()
  const staff = access(me)
  const { options } = usePremises()
  const premisesFor = (role: AppRole): PremisesSummary[] => options.filter((p) => canAssignRole(staff, { role, premisesId: p.id }))
  const roles = APP_ROLES.filter((role) => (locksPremises(role) ? premisesFor(role).length > 0 : canAssignRole(staff, { role, premisesId: null })))
  return { roles, premisesFor }
}

const usePremisesLabel = () => {
  const t = useT()
  const { options } = usePremises()
  return (id: string | null) => {
    if (id === null) return t('roles.wholeOrganization')
    const p = options.find((o) => o.id === id)
    return p ? `${p.code} · ${p.name}` : '—'
  }
}

/**
 * The premises where this person is the named pharmacist-in-charge: suspending them, or ending that role,
 * stops the premises selling until a new PIC is named (compliance review, 1.8C).
 */
function usePicWarning(userId: string, onlyPremisesId?: string | null) {
  const t = useT()
  const list = useQuery({ queryKey: PREMISES_LIST, queryFn: org.premisesList })
  const named = (list.data ?? []).filter((p) => p.picUserId === userId && (onlyPremisesId === undefined || p.id === onlyPremisesId))
  return named.length ? t('people.picWarning', { premises: named.map((p) => `${p.code} · ${p.name}`).join(', ') }) : null
}

/** Role, premises and start day: shared by "add person" and "give a role". */
function RoleFields({ prefix, role, setRole, premisesId, setPremisesId, from, setFrom }: {
  prefix: string
  role: AppRole | ''
  setRole: (r: AppRole) => void
  premisesId: string
  setPremisesId: (id: string) => void
  from: string
  setFrom: (d: string) => void
}) {
  const t = useT()
  const labels = useLabels()
  const { roles, premisesFor } = useRoleChoices()
  const choices = role ? premisesFor(role) : []
  return (
    <>
      <SelectField
        id={`${prefix}-role`}
        label={t('roles.role')}
        required
        value={role}
        onChange={(e) => {
          const r = e.target.value as AppRole
          setRole(r)
          const p = premisesFor(r)
          setPremisesId(locksPremises(r) && p.length === 1 ? p[0]!.id : '')
        }}
      >
        <option value="" disabled>
          —
        </option>
        {roles.map((r) => (
          <option key={r} value={r}>
            {labels.role(r)}
          </option>
        ))}
      </SelectField>
      {role && locksPremises(role) ? (
        <SelectField id={`${prefix}-premises`} label={t('roles.premises')} required value={premisesId} onChange={(e) => setPremisesId(e.target.value)}>
          <option value="" disabled>
            —
          </option>
          {choices.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} · {p.name}
            </option>
          ))}
        </SelectField>
      ) : role ? (
        <p className="self-end text-xs text-muted-foreground">{t('roles.wholeOrganizationNote')}</p>
      ) : null}
      <Field id={`${prefix}-from`} label={t('roles.from')} hint={t('roles.fromHint')} type="date" required min={darToday()} value={from} onChange={(e) => setFrom(e.target.value)} />
    </>
  )
}

/** A role assignment problem found before sending, in the same words the API would use. */
const problemError = (a: { role: AppRole; premisesId: string | null; effectiveFrom: string; effectiveTo: string | null }) => {
  const problem = roleAssignmentProblem(a, darToday())
  return problem ? new ApiError(400, problem, '') : null
}

function AddPerson({ onDone }: { onDone: () => void }) {
  const t = useT()
  const navigate = useNavigate()
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [staffNumber, setStaffNumber] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState<AppRole | ''>('')
  const [premisesId, setPremisesId] = useState('')
  const [from, setFrom] = useState(darToday())
  const add = useChange(
    async () => {
      if (!role) throw new ApiError(400, 'invalid_body', '')
      const a = { role, premisesId: locksPremises(role) ? premisesId : null, effectiveFrom: from, effectiveTo: null }
      const problem = problemError(a)
      if (problem) throw problem
      return people.create({ fullName: fullName.trim(), email: email.trim() || null, staffNumber: staffNumber.trim(), password, role: a.role, premisesId: a.premisesId, effectiveFrom: from })
    },
    [PEOPLE_LIST, ['staff']],
    (p) => void navigate({ to: '/people/$userId', params: { userId: p.id } }),
  )
  // The person and role were saved but the login was not (e.g. the staff number was taken meanwhile).
  const savedWithoutLogin = add.error instanceof ApiError && typeof add.error.detail.userId === 'string' ? add.error.detail.userId : null
  return (
    <form className="mt-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-2" onSubmit={onSubmit(() => add.mutate(undefined))}>
      <p className="text-sm sm:col-span-2">{t('people.addNote')}</p>
      <Field id="np-name" label={t('people.fullName')} required maxLength={120} value={fullName} onChange={(e) => setFullName(e.target.value)} />
      <Field id="np-email" label={`${t('people.email')} (${t('common.optional')})`} type="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
      <Field
        id="np-staff"
        label={t('people.staffNumber')}
        hint={t('people.staffNumberHint')}
        required
        pattern={STAFF_NUMBER}
        autoComplete="off"
        value={staffNumber}
        onChange={(e) => setStaffNumber(e.target.value)}
      />
      <Field
        id="np-password"
        label={t('people.firstPassword')}
        hint={t('people.firstPasswordHint')}
        type="password"
        required
        minLength={MIN_PASSWORD}
        maxLength={200}
        autoComplete="new-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <RoleFields prefix="np" role={role} setRole={setRole} premisesId={premisesId} setPremisesId={setPremisesId} from={from} setFrom={setFrom} />
      <div className="flex items-end gap-2 sm:col-span-2">
        <Button type="submit" disabled={add.isPending || !role || (locksPremises(role) && !premisesId)}>
          {t('people.add')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
      <div className="sm:col-span-2">
        {savedWithoutLogin ? (
          <Alert>
            {t('people.savedWithoutLogin')}{' '}
            <Link to="/people/$userId" params={{ userId: savedWithoutLogin }} className="font-medium underline">
              {t('people.openPerson')}
            </Link>
          </Alert>
        ) : null}
        <ErrorAlert error={add.error} />
      </div>
    </form>
  )
}

function StatusBadge({ status }: { status: Person['status'] }) {
  const t = useT()
  return status === 'Active' ? <Badge tone="good">{t('people.active')}</Badge> : <Badge tone="bad">{t('people.suspended')}</Badge>
}

/** Staff the caller may see: an Owner sees everyone, a General Manager the staff of their premises. */
export function PeopleList() {
  const t = useT()
  const labels = useLabels()
  const premisesLabel = usePremisesLabel()
  const list = useQuery({ queryKey: PEOPLE_LIST, queryFn: people.list })
  const { roles } = useRoleChoices()
  const [adding, setAdding] = useState(false)
  return (
    <Section
      title={t('nav.people')}
      actions={
        roles.length && !adding ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            {t('people.add')}
          </Button>
        ) : null
      }
    >
      {list.isPending ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
      <ErrorAlert error={list.error} />
      {list.data?.length === 0 ? <Empty /> : null}
      {list.data?.length ? (
        <Table>
          <thead>
            <tr>
              <th>{t('people.fullName')}</th>
              <th>{t('people.login')}</th>
              <th>{t('roles.title')}</th>
              <th>{t('people.status')}</th>
              <th aria-hidden />
            </tr>
          </thead>
          <tbody>
            {list.data.map((p) => (
              <tr key={p.id}>
                <td className="font-medium">{p.fullName}</td>
                <td>{p.login ?? <span className="text-muted-foreground">{t('people.noLogin')}</span>}</td>
                <td>
                  {p.assignments.length === 0 ? (
                    <span className="text-muted-foreground">{t('roles.none')}</span>
                  ) : (
                    <ul>
                      {p.assignments.map((a) => (
                        <li key={a.id}>
                          {labels.role(a.role)}
                          {a.premisesId ? <span className="text-muted-foreground"> · {premisesLabel(a.premisesId)}</span> : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                <td>
                  <StatusBadge status={p.status} />
                </td>
                <td>
                  <Link to="/people/$userId" params={{ userId: p.id }} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                    {t('common.open')}
                    <span className="sr-only"> {p.fullName}</span>
                    <ChevronRight aria-hidden className="size-4" />
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {adding ? <AddPerson onDone={() => setAdding(false)} /> : null}
    </Section>
  )
}

function CreateLogin({ person, onDone }: { person: Person; onDone: () => void }) {
  const t = useT()
  const [staffNumber, setStaffNumber] = useState('')
  const [password, setPassword] = useState('')
  const create = useChange(() => people.createLogin(person.id, { staffNumber: staffNumber.trim(), password }), personKeys(person.id), onDone)
  return (
    <form className="mt-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-2" onSubmit={onSubmit(() => create.mutate(undefined))}>
      <Field id="login-staff" label={t('people.staffNumber')} hint={t('people.staffNumberHint')} required pattern={STAFF_NUMBER} autoComplete="off" value={staffNumber} onChange={(e) => setStaffNumber(e.target.value)} />
      <Field
        id="login-password"
        label={t('people.firstPassword')}
        hint={t('people.firstPasswordHint')}
        type="password"
        required
        minLength={MIN_PASSWORD}
        maxLength={200}
        autoComplete="new-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" disabled={create.isPending}>
          {t('people.createLogin')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
      <div className="sm:col-span-2">
        <ErrorAlert error={create.error} />
      </div>
    </form>
  )
}

/** Name, email, login and status; changes by those who manage this person (never themselves). */
function DetailsSection({ person, canManage }: { person: Person; canManage: boolean }) {
  const t = useT()
  const keys = personKeys(person.id)
  const [mode, setMode] = useState<'view' | 'edit' | 'login' | 'status'>('view')
  const [fullName, setFullName] = useState(person.fullName)
  const [email, setEmail] = useState(person.email ?? '')
  const close = () => setMode('view')
  const save = useChange(
    () => {
      const b: { fullName?: string; email?: string | null } = {}
      if (fullName.trim() !== person.fullName) b.fullName = fullName.trim()
      if ((email.trim() || null) !== person.email) b.email = email.trim() || null
      if (Object.keys(b).length === 0) return Promise.resolve(person)
      return people.update(person.id, b)
    },
    keys,
    close,
  )
  const suspended = person.status === 'Suspended'
  const picWarning = usePicWarning(person.id)
  const status = useChange((reason: string) => (suspended ? people.reactivate(person.id, reason) : people.suspend(person.id, reason)), keys, close)
  const start = (m: typeof mode) => {
    setFullName(person.fullName)
    setEmail(person.email ?? '')
    save.reset()
    status.reset()
    setMode(m)
  }
  const rows: Array<[string, string]> = [
    [t('people.fullName'), person.fullName],
    [t('people.email'), person.email ?? '—'],
    [t('people.login'), person.login ?? t('people.noLogin')],
  ]
  return (
    <Section
      title={t('people.details')}
      actions={
        canManage && mode === 'view' ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => start('edit')}>
              {t('common.edit')}
            </Button>
            {person.login ? null : (
              <Button size="sm" variant="outline" onClick={() => start('login')}>
                {t('people.createLogin')}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => start('status')}>
              {suspended ? t('people.reactivate') : t('people.suspend')}
            </Button>
          </div>
        ) : null
      }
    >
      {mode === 'edit' ? (
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={onSubmit(() => save.mutate(undefined))}>
          <Field id="pd-name" label={t('people.fullName')} required maxLength={120} value={fullName} onChange={(e) => setFullName(e.target.value)} />
          <Field id="pd-email" label={`${t('people.email')} (${t('common.optional')})`} type="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" disabled={save.isPending}>
              {t('common.save')}
            </Button>
            <Button type="button" variant="outline" onClick={close}>
              {t('common.cancel')}
            </Button>
          </div>
          <div className="sm:col-span-2">
            <ErrorAlert error={save.error} />
          </div>
        </form>
      ) : (
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
          <dt className="text-muted-foreground">{t('people.status')}</dt>
          <dd>
            <StatusBadge status={person.status} />
          </dd>
        </dl>
      )}
      {mode === 'login' ? <CreateLogin person={person} onDone={close} /> : null}
      {mode === 'status' ? (
        <ReasonForm
          id="person-status-reason"
          label={suspended ? t('people.reactivate') : t('people.suspend')}
          note={suspended ? t('people.reactivateNote') : [t('people.suspendNote'), picWarning].filter(Boolean).join(' ')}
          onConfirm={(reason) => status.mutate(reason)}
          onCancel={close}
          pending={status.isPending}
          error={status.error}
        />
      ) : null}
    </Section>
  )
}

function EndRole({ userId, assignment, onDone }: { userId: string; assignment: Assignment; onDone: () => void }) {
  const t = useT()
  const today = darToday()
  // As the API: today at the earliest; a role that has not started yet ends the day before it starts.
  const cancelFuture = previousDay(assignment.effectiveFrom)
  const earliest = cancelFuture > earliestLastDay(today) ? cancelFuture : earliestLastDay(today)
  const [lastDay, setLastDay] = useState(earliest)
  const [reason, setReason] = useState('')
  const isPicRole = assignment.role === 'Superintendent / PIC'
  const picWarning = usePicWarning(isPicRole ? userId : '', assignment.premisesId)
  const end = useChange((b: { lastDay: string; reason: string }) => people.endRole(assignment.id, b), [['person'], PEOPLE_LIST, ['staff'], ['readiness']], onDone)
  return (
    <form className="mt-2 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-2" onSubmit={onSubmit(() => end.mutate({ lastDay, reason: reason.trim() }))}>
      <p className="text-sm sm:col-span-2">{t('roles.endNote')}</p>
      {picWarning ? <p className="text-sm font-medium text-[#b75000] sm:col-span-2">{picWarning}</p> : null}
      <Field id={`end-${assignment.id}-day`} label={t('roles.lastDay')} type="date" required min={earliest} value={lastDay} onChange={(e) => setLastDay(e.target.value)} />
      <Field id={`end-${assignment.id}-reason`} label={t('common.reason')} hint={t('common.reasonHint')} required minLength={3} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" disabled={end.isPending || reason.trim().length < 3}>
          {t('roles.end')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
      <div className="sm:col-span-2">
        <ErrorAlert error={end.error} />
      </div>
    </form>
  )
}

function AddRole({ person, onDone }: { person: Person; onDone: () => void }) {
  const t = useT()
  const [role, setRole] = useState<AppRole | ''>('')
  const [premisesId, setPremisesId] = useState('')
  const [from, setFrom] = useState(darToday())
  const [to, setTo] = useState('')
  const add = useChange(
    async () => {
      if (!role) throw new ApiError(400, 'invalid_body', '')
      const a = { role, premisesId: locksPremises(role) ? premisesId : null, effectiveFrom: from, effectiveTo: to || null }
      const problem = problemError(a)
      if (problem) throw problem
      return people.assignRole(person.id, a)
    },
    personKeys(person.id),
    onDone,
  )
  return (
    <form className="mt-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-2" onSubmit={onSubmit(() => add.mutate(undefined))}>
      <RoleFields prefix="ar" role={role} setRole={setRole} premisesId={premisesId} setPremisesId={setPremisesId} from={from} setFrom={setFrom} />
      <Field id="ar-to" label={`${t('roles.to')} (${t('common.optional')})`} hint={t('roles.toHint')} type="date" min={from || darToday()} value={to} onChange={(e) => setTo(e.target.value)} />
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" disabled={add.isPending || !role || (locksPremises(role) && !premisesId)}>
          {t('roles.add')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
      <div className="sm:col-span-2">
        <ErrorAlert error={add.error} />
      </div>
    </form>
  )
}

/** Current and future roles. Ending one keeps it until the end of its last day; history is in the audit log. */
function RolesSection({ person, canManage }: { person: Person; canManage: boolean }) {
  const t = useT()
  const labels = useLabels()
  const me = useMe()
  const staff = access(me)
  const premisesLabel = usePremisesLabel()
  const { roles } = useRoleChoices()
  const [adding, setAdding] = useState(false)
  const [ending, setEnding] = useState<string | null>(null)
  return (
    <Section
      title={t('roles.title')}
      intro={t('roles.intro')}
      actions={
        canManage && roles.length && !adding ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            {t('roles.add')}
          </Button>
        ) : null
      }
    >
      {person.assignments.length === 0 ? <p className="text-sm text-muted-foreground">{t('roles.none')}</p> : null}
      {person.assignments.length ? (
        <Table>
          <thead>
            <tr>
              <th>{t('roles.role')}</th>
              <th>{t('roles.premises')}</th>
              <th>{t('roles.from')}</th>
              <th>{t('roles.to')}</th>
              <th aria-hidden />
            </tr>
          </thead>
          <tbody>
            {person.assignments.map((a) => (
              <tr key={a.id}>
                <td className="font-medium">{labels.role(a.role)}</td>
                <td>{premisesLabel(a.premisesId)}</td>
                <td>{a.effectiveFrom}</td>
                <td>{a.effectiveTo ?? t('roles.noEnd')}</td>
                <td>
                  {canManage && canAssignRole(staff, a) && ending !== a.id ? (
                    <Button size="sm" variant="outline" onClick={() => setEnding(a.id)}>
                      {t('roles.end')}
                      <span className="sr-only">
                        {' '}
                        {labels.role(a.role)} {premisesLabel(a.premisesId)}
                      </span>
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {ending ? (
        (() => {
          const a = person.assignments.find((x) => x.id === ending)
          return a ? <EndRole userId={person.id} assignment={a} onDone={() => setEnding(null)} /> : null
        })()
      ) : null}
      {adding ? <AddRole person={person} onDone={() => setAdding(false)} /> : null}
    </Section>
  )
}

export function PersonDetail({ userId }: { userId: string }) {
  const t = useT()
  const me = useMe()
  const person = useQuery({ queryKey: ['person', userId], queryFn: () => people.get(userId) })
  if (person.isPending) return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
  if (person.isError) return <ErrorAlert error={person.error} />
  const p = person.data
  const isSelf = p.id === me.user.id
  const canManage = canManageUser(access(me), targetOf(p))
  return (
    <div className="grid gap-5">
      <div>
        <Link to="/people" className="text-xs text-muted-foreground hover:underline">
          ← {t('nav.people')}
        </Link>
        <h2 className="mt-1 flex flex-wrap items-center gap-2 text-xl font-semibold">
          {p.fullName}
          <StatusBadge status={p.status} />
        </h2>
        {isSelf ? <p className="mt-1 text-xs text-muted-foreground">{t('people.self')}</p> : null}
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        <DetailsSection person={p} canManage={canManage} />
        <RolesSection person={p} canManage={canManage} />
      </div>
      <CredentialsSection userId={p.id} holderName={p.fullName} />
    </div>
  )
}
