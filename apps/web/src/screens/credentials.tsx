import { CREDENTIAL_DESIGNATIONS, type CredentialDesignation } from '@hola/domain'
import { canEditCredential, canRecordCredential } from '@hola/rules'
import { useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { useEffect, useState } from 'react'
import { evidenceProblem, EvidenceInput } from '../components/evidence.tsx'
import { Empty, ErrorAlert, onSubmit, ReasonForm, Section, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Alert } from '../components/ui/card.tsx'
import { Field, SelectField } from '../components/ui/field.tsx'
import { useT } from '../i18n/index.ts'
import { ApiError, type PremisesSummary } from '../lib/api.ts'
import { darTime, darToday, useLabels } from '../lib/labels.ts'
import { org } from '../lib/org.ts'
import { credentialKeys, credentials, credentialTone, type Credential, type CredentialDetails, type SeenCredential } from '../lib/people.ts'
import { access, useMe, usePremises } from '../lib/premises.tsx'

const nextDay = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

/** Uploads the evidence file, if one was chosen, refusing locally what the API would refuse. */
async function uploaded(file: File | null): Promise<string | null> {
  if (!file) return null
  const problem = evidenceProblem(file)
  if (problem) throw new ApiError(400, problem, '')
  return (await credentials.uploadEvidence(file)).id
}

/** Records a credential, or edits one (only what changed is sent). */
function CredentialForm({ userId, existing, premisesChoices, onDone }: { userId: string; existing?: Credential; premisesChoices: PremisesSummary[]; onDone: () => void }) {
  const t = useT()
  const labels = useLabels()
  const [premisesId, setPremisesId] = useState(existing?.premisesId ?? (premisesChoices.length === 1 ? premisesChoices[0]!.id : ''))
  const [designation, setDesignation] = useState<CredentialDesignation>(existing?.designation ?? 'Pharmacist')
  const [registrationNumber, setRegistrationNumber] = useState(existing?.registrationNumber ?? '')
  const [issuingAuthority, setIssuingAuthority] = useState(existing?.issuingAuthority ?? '')
  const [expiry, setExpiry] = useState(existing?.expiry ?? '')
  const [file, setFile] = useState<File | null>(null)
  const save = useChange(
    async () => {
      const details: CredentialDetails = { designation, registrationNumber: registrationNumber.trim(), issuingAuthority: issuingAuthority.trim(), expiry }
      if (!existing) {
        const evidenceDocumentId = await uploaded(file)
        return credentials.record({ userId, premisesId, ...details, evidenceDocumentId })
      }
      const b: Parameters<typeof credentials.update>[1] = {}
      if (details.designation !== existing.designation) b.designation = details.designation
      if (details.registrationNumber !== existing.registrationNumber) b.registrationNumber = details.registrationNumber
      if (details.issuingAuthority !== existing.issuingAuthority) b.issuingAuthority = details.issuingAuthority
      if (details.expiry !== existing.expiry) b.expiry = details.expiry
      const evidenceDocumentId = await uploaded(file)
      if (evidenceDocumentId) b.evidenceDocumentId = evidenceDocumentId
      // Nothing changed: no request, so no empty "updated" record in the audit log.
      if (Object.keys(b).length === 0) return existing
      return credentials.update(existing.id, b)
    },
    credentialKeys(userId),
    onDone,
  )
  const prefix = existing ? `cred-${existing.id}` : 'cred-new'
  return (
    <form className="mt-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-2" onSubmit={onSubmit(() => save.mutate(undefined))}>
      <p className="text-sm sm:col-span-2">{existing ? t('credentials.editNote') : t('credentials.recordNote')}</p>
      {existing ? null : (
        <SelectField id={`${prefix}-premises`} label={t('credentials.premises')} required value={premisesId} onChange={(e) => setPremisesId(e.target.value)}>
          <option value="" disabled>
            —
          </option>
          {premisesChoices.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} · {p.name}
            </option>
          ))}
        </SelectField>
      )}
      <SelectField id={`${prefix}-designation`} label={t('credentials.designation')} value={designation} onChange={(e) => setDesignation(e.target.value as CredentialDesignation)}>
        {CREDENTIAL_DESIGNATIONS.map((d) => (
          <option key={d} value={d}>
            {labels.designation(d)}
          </option>
        ))}
      </SelectField>
      <Field id={`${prefix}-number`} label={t('credentials.registrationNumber')} required maxLength={60} value={registrationNumber} onChange={(e) => setRegistrationNumber(e.target.value)} />
      <Field
        id={`${prefix}-authority`}
        label={t('credentials.issuingAuthority')}
        hint={t('credentials.issuingAuthorityHint')}
        required
        maxLength={120}
        value={issuingAuthority}
        onChange={(e) => setIssuingAuthority(e.target.value)}
      />
      <Field id={`${prefix}-expiry`} label={t('credentials.expiry')} type="date" required min={nextDay(darToday())} value={expiry} onChange={(e) => setExpiry(e.target.value)} />
      <div className="sm:col-span-2">
        <EvidenceInput id={`${prefix}-evidence`} label={existing?.evidenceDocumentId ? t('credentials.replaceEvidence') : t('credentials.evidence')} hint={t('credentials.evidenceHint')} onFile={setFile} />
      </div>
      {existing?.status === 'Verified' ? <p className="text-sm text-[#b75000] sm:col-span-2">{t('credentials.reverifyWarning')}</p> : null}
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" disabled={save.isPending || (!existing && !premisesId)}>
          {existing ? t('common.save') : t('credentials.record')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
      <div className="sm:col-span-2">
        <ErrorAlert error={save.error} />
      </div>
    </form>
  )
}

/** One credential: its details, evidence, and the actions the caller may take. */
function CredentialItem({ c, holderName, premisesLabel, verifier, premisesChoices }: {
  c: Credential
  holderName: string
  premisesLabel: string
  verifier: boolean
  premisesChoices: PremisesSummary[]
}) {
  const t = useT()
  const labels = useLabels()
  const me = useMe()
  const staff = access(me)
  const keys = credentialKeys(c.userId)
  const isOwner = me.roles.includes('Owner')
  const isHolder = c.userId === me.user.id
  const [editing, setEditing] = useState(false)
  const [suspending, setSuspending] = useState(false)
  /**
   * As for the licence (security review of Step 1.8 PR B): the verifier attests to the evidence they
   * downloaded in this view (`opened`), and to the details frozen when the form opened (`snapshot`),
   * which is what is sent. A credential that changes while the form is open closes it.
   */
  const [opened, setOpened] = useState<string | null>(null)
  const [snapshot, setSnapshot] = useState<SeenCredential | null>(null)
  const [checked, setChecked] = useState(false)
  const [changed, setChanged] = useState(false)
  const verify = useChange((seen: SeenCredential) => credentials.verify(c.id, seen), keys, () => setSnapshot(null))
  const suspend = useChange((reason: string) => credentials.suspend(c.id, reason), keys, () => setSuspending(false))

  // An Owner verifies only while nobody in the organization can (the API decides); never the holder.
  // Past its expiry day it can never be verified (the API refuses credential_expired): record a new one.
  const pendingExpired = c.status === 'Pending verification' && c.expiry <= darToday()
  const mayVerify = (verifier || isOwner) && !isHolder && c.status === 'Pending verification' && !pendingExpired && c.evidenceDocumentId !== null
  const openedCurrent = opened !== null && opened === c.evidenceDocumentId
  const canEdit = c.status !== 'Suspended' && canEditCredential(staff, c)
  const canSuspend = (isOwner || verifier) && c.status !== 'Suspended'

  useEffect(() => {
    if (!snapshot || verify.isPending) return
    const same =
      snapshot.designation === c.designation &&
      snapshot.registrationNumber === c.registrationNumber &&
      snapshot.issuingAuthority === c.issuingAuthority &&
      snapshot.expiry === c.expiry &&
      snapshot.evidenceDocumentId === c.evidenceDocumentId &&
      c.status === 'Pending verification'
    if (!same) {
      setSnapshot(null)
      setOpened(null)
      setChanged(true)
    }
  }, [c, snapshot, verify.isPending])

  const download = (
    <a
      href={credentials.evidenceUrl(c.id)}
      download
      onClick={() => setOpened(c.evidenceDocumentId)}
      className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
    >
      <Download aria-hidden className="size-4" />
      {t('credentials.download')}
    </a>
  )
  const startVerifying = () => {
    if (!openedCurrent || !opened) return
    setChecked(false)
    setChanged(false)
    verify.reset()
    setSnapshot({ designation: c.designation, registrationNumber: c.registrationNumber, issuingAuthority: c.issuingAuthority, expiry: c.expiry, evidenceDocumentId: opened })
  }
  const rows = (s: Pick<Credential, 'designation' | 'registrationNumber' | 'issuingAuthority' | 'expiry'>): Array<[string, string]> => [
    [t('credentials.premises'), premisesLabel],
    [t('credentials.designation'), labels.designation(s.designation)],
    [t('credentials.registrationNumber'), s.registrationNumber],
    [t('credentials.issuingAuthority'), s.issuingAuthority],
    [t('credentials.expiry'), s.expiry],
  ]
  const expiredVerified = c.status === 'Verified' && !c.valid

  return (
    <li className="grid gap-3 border-t py-3 text-sm first:border-t-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{labels.designation(c.designation)}</span>
        <Badge tone={pendingExpired ? 'bad' : credentialTone(c)}>
          {expiredVerified ? t('credentials.expiredVerified') : pendingExpired ? t('credentials.pendingExpired') : labels.credentialStatus(c.status)}
        </Badge>
        {c.status === 'Verified' && c.verifiedAt ? <span className="text-xs text-muted-foreground">{t('credentials.verifiedAt', { when: darTime(c.verifiedAt) })}</span> : null}
      </div>
      <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
        {rows(c).map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
        <dt className="text-muted-foreground">{t('credentials.evidence')}</dt>
        <dd>{c.evidenceDocumentId ? download : t('credentials.noEvidence')}</dd>
      </dl>

      {isHolder && c.status === 'Pending verification' ? <p className="text-xs text-muted-foreground">{t('credentials.cannotVerifyOwn')}</p> : null}
      {c.status === 'Pending verification' && !c.evidenceDocumentId ? <p className="text-xs text-muted-foreground">{t('credentials.needsEvidence')}</p> : null}
      {changed ? <Alert>{t('credentials.changedWhileOpen')}</Alert> : null}

      {mayVerify && !snapshot ? (
        <div className="grid gap-1">
          <div>
            <Button size="sm" disabled={!openedCurrent} onClick={startVerifying}>
              {t('credentials.verify')}
            </Button>
          </div>
          {!openedCurrent ? <p className="text-xs text-muted-foreground">{t('credentials.openFirst')}</p> : null}
          {isOwner && !verifier ? <p className="text-xs text-muted-foreground">{t('credentials.ownerVerifies')}</p> : null}
        </div>
      ) : null}
      {mayVerify && snapshot ? (
        <form className="grid gap-3 rounded-lg border border-input p-3" onSubmit={onSubmit(() => verify.mutate(snapshot))}>
          <p>{t('credentials.verifyIntro')}</p>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">{t('credentials.holder')}</dt>
            <dd className="font-medium">{holderName}</dd>
            {rows(snapshot).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="font-medium">{v}</dd>
              </div>
            ))}
            <dt className="text-muted-foreground">{t('credentials.evidence')}</dt>
            <dd>{download}</dd>
          </dl>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            {t('credentials.verifyCheck', { holder: holderName })}
          </label>
          <ErrorAlert error={verify.error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={!checked || verify.isPending}>
              {t('credentials.verifyConfirm')}
            </Button>
            <Button type="button" variant="outline" onClick={() => setSnapshot(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : null}

      {(canEdit && !editing) || (canSuspend && !suspending) ? (
        <div className="flex flex-wrap gap-2">
          {canEdit && !editing ? (
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              {t('common.edit')}
            </Button>
          ) : null}
          {canSuspend && !suspending ? (
            <Button size="sm" variant="outline" onClick={() => setSuspending(true)}>
              {t('credentials.suspend')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {editing ? <CredentialForm userId={c.userId} existing={c} premisesChoices={premisesChoices} onDone={() => setEditing(false)} /> : null}
      {suspending ? (
        <ReasonForm
          id={`suspend-cred-${c.id}`}
          label={t('credentials.suspend')}
          note={t('credentials.suspendNote')}
          onConfirm={(reason) => suspend.mutate(reason)}
          onCancel={() => setSuspending(false)}
          pending={suspend.isPending}
          error={suspend.error}
        />
      ) : null}
    </li>
  )
}

/**
 * A person's professional credentials (spec §3.3): app role ≠ professional authority. Recorded by the
 * holder, an Owner or a General Manager of the premises; verified by a pharmacist verifier, never the holder.
 */
export function CredentialsSection({ userId, holderName, title }: { userId: string; holderName: string; title?: string }) {
  const t = useT()
  const me = useMe()
  const staff = access(me)
  const { options } = usePremises()
  const list = useQuery({ queryKey: ['credentials', userId], queryFn: () => credentials.ofUser(userId) })
  const [recording, setRecording] = useState(false)
  // Only a Superintendent / PIC can be a verifier (a valid Pharmacist credential); ask the API rather than guess.
  const holdsPicRole = staff.assignments.some((a) => a.role === 'Superintendent / PIC')
  const anyPremises = staff.assignments.find((a) => a.role === 'Superintendent / PIC')?.premisesId ?? null
  const authority = useQuery({ queryKey: ['authority', anyPremises], queryFn: () => org.authority(anyPremises!), enabled: holdsPicRole && anyPremises !== null })
  const verifier = authority.data?.verifiesCredentials === true
  const recordChoices = options.filter((p) => canRecordCredential(staff, { userId, premisesId: p.id }))
  const premisesLabel = (id: string) => {
    const p = options.find((o) => o.id === id)
    return p ? `${p.code} · ${p.name}` : '—'
  }
  return (
    <Section
      title={title ?? t('credentials.title')}
      intro={t('credentials.intro')}
      actions={
        recordChoices.length && !recording ? (
          <Button size="sm" variant="outline" onClick={() => setRecording(true)}>
            {t('credentials.record')}
          </Button>
        ) : null
      }
    >
      {list.isPending ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
      <ErrorAlert error={list.error} />
      {list.data?.length === 0 ? <Empty /> : null}
      {list.data?.length ? (
        <ul>
          {list.data.map((c) => (
            <CredentialItem key={c.id} c={c} holderName={holderName} premisesLabel={premisesLabel(c.premisesId)} verifier={verifier} premisesChoices={recordChoices} />
          ))}
        </ul>
      ) : null}
      {recording ? <CredentialForm userId={userId} premisesChoices={recordChoices} onDone={() => setRecording(false)} /> : null}
    </Section>
  )
}
