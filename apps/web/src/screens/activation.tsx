import { canAttachLicenceEvidence, canNamePic, canSwitchSelling, picCandidates, rolesAtPremises } from '@hola/rules'
import { useQuery } from '@tanstack/react-query'
import { CircleAlert, CircleCheck, Download, Upload } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { ErrorAlert, onSubmit, ReasonForm, Section, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Alert } from '../components/ui/card.tsx'
import { Button } from '../components/ui/button.tsx'
import { SelectField } from '../components/ui/field.tsx'
import { useT } from '../i18n/index.ts'
import { darTime, darToday, useLabels } from '../lib/labels.ts'
import { licenceTone, org, premisesKeys, type Premises, type Readiness } from '../lib/org.ts'
import { ApiError } from '../lib/api.ts'
import { access, useMe } from '../lib/premises.tsx'

type ItemKey = Readiness['items'][number]['key']
type SeenLicence = { licenceNumber: string; licenceExpiry: string; evidenceDocumentId: string }
const EVIDENCE_TYPES = ['application/pdf', 'image/jpeg', 'image/png']
const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024

function Item({ ready, label, problem, children }: { ready: boolean; label: string; problem: string | null; children?: ReactNode }) {
  return (
    <li className="grid gap-2 border-t py-3 first:border-t-0">
      <div className="flex items-start gap-2">
        {ready ? <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" /> : <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-[#b75000]" />}
        <div>
          <p className="text-sm font-medium">{label}</p>
          {!ready && problem ? <p className="text-xs text-muted-foreground">{problem}</p> : null}
        </div>
      </div>
      {children ? <div className="pl-6">{children}</div> : null}
    </li>
  )
}

/** Licence: status, evidence (download, attach), verification by a pharmacist, suspension. */
function LicencePanel({ premises, verifier, picHere }: { premises: Premises; verifier: boolean; picHere: boolean }) {
  const t = useT()
  const labels = useLabels()
  const me = useMe()
  const staff = access(me)
  const keys = premisesKeys(premises.id)
  const [file, setFile] = useState<File | null>(null)
  const [fileProblem, setFileProblem] = useState<string | null>(null)
  const [suspending, setSuspending] = useState(false)
  /**
   * Verification attests to what the verifier actually looked at (security review of Step 1.8 PR B):
   * - `opened` is the evidence id as it was when they downloaded it in this view (the download serves the
   *   current file, so if it changed in between, the API answers licence_changed: it fails safe);
   * - `snapshot` freezes number, expiry and that evidence id when the form opens, and is what is sent.
   * The page may reload the premises at any time; a snapshot that no longer matches closes the form.
   */
  const [opened, setOpened] = useState<string | null>(null)
  const [snapshot, setSnapshot] = useState<SeenLicence | null>(null)
  const [checked, setChecked] = useState(false)
  const [changed, setChanged] = useState(false)
  const upload = useChange((f: File) => org.attachLicenceEvidence(premises.id, f), keys, () => setFile(null))
  const verify = useChange((seen: SeenLicence) => org.verifyLicence(premises.id, seen), keys, () => setSnapshot(null))
  const suspend = useChange((reason: string) => org.suspendLicence(premises.id, reason), keys, () => setSuspending(false))
  const isOwner = me.roles.includes('Owner')
  const canAttach = canAttachLicenceEvidence(staff, premises.id)
  const canDownload = canAttach || picHere || verifier
  const isNamedPic = premises.picUserId === me.user.id
  const complete = Boolean(premises.licenceNumber && premises.licenceExpiry && premises.licenceEvidenceDocumentId)
  const canVerify = verifier && !isNamedPic && premises.licenceStatus === 'Pending verification' && complete
  const openedCurrent = opened !== null && opened === premises.licenceEvidenceDocumentId

  useEffect(() => {
    // While our own verification is in flight, the reload it triggers is expected, not a change.
    if (!snapshot || verify.isPending) return
    const same =
      snapshot.licenceNumber === premises.licenceNumber &&
      snapshot.licenceExpiry === premises.licenceExpiry &&
      snapshot.evidenceDocumentId === premises.licenceEvidenceDocumentId &&
      premises.licenceStatus === 'Pending verification'
    if (!same) {
      setSnapshot(null)
      setOpened(null)
      setChanged(true)
    }
  }, [premises, snapshot, verify.isPending])

  const download = (
    <a
      href={org.licenceEvidenceUrl(premises.id)}
      download
      onClick={() => setOpened(premises.licenceEvidenceDocumentId)}
      className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
    >
      <Download aria-hidden className="size-4" />
      {t('activation.download')}
    </a>
  )
  const startVerifying = () => {
    if (!openedCurrent || !premises.licenceNumber || !premises.licenceExpiry || !opened) return
    setChecked(false)
    setChanged(false)
    verify.reset()
    setSnapshot({ licenceNumber: premises.licenceNumber, licenceExpiry: premises.licenceExpiry, evidenceDocumentId: opened })
  }
  return (
    <div className="grid gap-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">{t('activation.licenceStatus')}:</span>
        <Badge tone={licenceTone(premises.licenceStatus)}>{labels.licence(premises.licenceStatus)}</Badge>
        {premises.licenceStatus === 'Verified' && premises.licenceVerifiedAt ? (
          <span className="text-xs text-muted-foreground">{t('activation.verifiedAt', { when: darTime(premises.licenceVerifiedAt) })}</span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">{t('activation.evidence')}:</span>
        {premises.licenceEvidenceDocumentId ? (
          canDownload ? (
            download
          ) : (
            <span>✓</span>
          )
        ) : (
          <span>{t('activation.noEvidence')}</span>
        )}
      </div>

      {canAttach ? (
        <form
          className="grid gap-2"
          onSubmit={onSubmit(() => {
            if (!file) return
            // Checked here only to save sending a file the API would refuse; the API checks the bytes.
            const problem = !EVIDENCE_TYPES.includes(file.type) ? 'unsupported_document_type' : file.size > MAX_EVIDENCE_BYTES ? 'document_too_large' : null
            setFileProblem(problem)
            if (!problem) upload.mutate(file)
          })}
        >
          {fileProblem ? <Alert>{labels.error(new ApiError(400, fileProblem, ''))}</Alert> : null}
          <div className="grid gap-1">
            <label htmlFor="licence-evidence-file" className="font-medium">
              {t('activation.upload')}
            </label>
            <input
              id="licence-evidence-file"
              type="file"
              accept="application/pdf,image/jpeg,image/png"
              aria-describedby="licence-evidence-hint"
              className="text-sm file:mr-3 file:rounded-md file:border file:border-input file:bg-background file:px-3 file:py-1.5"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            <span id="licence-evidence-hint" className="text-xs text-muted-foreground">
              {t('activation.uploadHint')}
            </span>
            {premises.licenceStatus === 'Verified' ? <span className="text-xs text-[#b75000]">{t('activation.uploadReverify')}</span> : null}
          </div>
          <div>
            <Button size="sm" type="submit" variant="outline" disabled={!file || upload.isPending}>
              <Upload aria-hidden />
              {t('activation.upload')}
            </Button>
          </div>
          <ErrorAlert error={upload.error} />
        </form>
      ) : null}

      {verifier && isNamedPic && premises.licenceStatus === 'Pending verification' ? <p className="text-xs text-muted-foreground">{t('activation.cannotVerifyOwn')}</p> : null}
      {changed ? <Alert>{t('activation.changedWhileOpen')}</Alert> : null}
      {canVerify && !snapshot ? (
        <div className="grid gap-1">
          <div>
            <Button size="sm" disabled={!openedCurrent} onClick={startVerifying}>
              {t('activation.verify')}
            </Button>
          </div>
          {!openedCurrent ? <p className="text-xs text-muted-foreground">{t('activation.openFirst')}</p> : null}
        </div>
      ) : null}
      {canVerify && snapshot ? (
        <form className="grid gap-3 rounded-lg border border-input p-3" onSubmit={onSubmit(() => verify.mutate(snapshot))}>
          <p>{t('activation.verifyIntro')}</p>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">{t('premises.label')}</dt>
            <dd className="font-medium">
              {premises.code} · {premises.name}
            </dd>
            <dt className="text-muted-foreground">{t('premisesList.category')}</dt>
            <dd className="font-medium">{labels.category(premises.category)}</dd>
            <dt className="text-muted-foreground">{t('premisesDetail.licenceNumber')}</dt>
            <dd className="font-medium">{snapshot.licenceNumber}</dd>
            <dt className="text-muted-foreground">{t('premisesDetail.licenceExpiry')}</dt>
            <dd className="font-medium">{snapshot.licenceExpiry}</dd>
            <dt className="text-muted-foreground">{t('activation.evidence')}</dt>
            <dd>{download}</dd>
          </dl>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            {t('activation.verifyCheck', { premises: `${premises.code} · ${premises.name}` })}
          </label>
          <ErrorAlert error={verify.error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={!checked || verify.isPending}>
              {t('activation.verifyConfirm')}
            </Button>
            <Button type="button" variant="outline" onClick={() => setSnapshot(null)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : null}

      {(isOwner || verifier) && premises.licenceStatus !== 'Expired / suspended' && !suspending ? (
        <div>
          <Button size="sm" variant="outline" onClick={() => setSuspending(true)}>
            {t('activation.suspend')}
          </Button>
        </div>
      ) : null}
      {suspending ? (
        <ReasonForm
          id="suspend-reason"
          label={t('activation.suspend')}
          note={t('activation.suspendNote')}
          onConfirm={(reason) => suspend.mutate(reason)}
          onCancel={() => setSuspending(false)}
          pending={suspend.isPending}
          error={suspend.error}
        />
      ) : null}
    </div>
  )
}

/** The named PIC; an Owner names one from those holding the Superintendent / PIC role here today. */
function PicPanel({ premises }: { premises: Premises }) {
  const t = useT()
  const me = useMe()
  const canName = canNamePic(access(me))
  const staff = useQuery({ queryKey: ['staff'], queryFn: org.staff, enabled: canName })
  const [choice, setChoice] = useState('')
  const name = useChange((userId: string) => org.namePic(premises.id, userId), premisesKeys(premises.id), () => setChoice(''))
  const candidates = picCandidates(staff.data ?? [], premises.id, darToday()).filter((u) => u.id !== premises.picUserId)
  return (
    <div className="grid gap-3 text-sm">
      <p>
        <span className="text-muted-foreground">{t('activation.pic')}: </span>
        <span className="font-medium">{premises.picUserId ? (premises.picAssignment ?? '—') : t('activation.picNone')}</span>
      </p>
      {canName ? (
        staff.isPending ? (
          <p className="text-muted-foreground">{t('common.loading')}</p>
        ) : candidates.length === 0 ? (
          premises.picUserId ? null : <p className="text-xs text-muted-foreground">{t('activation.picNoCandidates')}</p>
        ) : (
          <form className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end" onSubmit={onSubmit(() => choice && name.mutate(choice))}>
            <SelectField id="pic-choice" label={t('activation.picChoose')} hint={t('activation.picNote')} value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="" disabled>
                —
              </option>
              {candidates.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.fullName}
                </option>
              ))}
            </SelectField>
            <Button type="submit" disabled={!choice || name.isPending}>
              {t('activation.picName')}
            </Button>
          </form>
        )
      ) : null}
      <ErrorAlert error={staff.error ?? name.error} />
    </div>
  )
}

function SellingPanel({ premises, readiness }: { premises: Premises; readiness: Readiness }) {
  const t = useT()
  const labels = useLabels()
  const me = useMe()
  const keys = premisesKeys(premises.id)
  const [disabling, setDisabling] = useState(false)
  const enable = useChange(() => org.enableSelling(premises.id), keys)
  const disable = useChange((reason: string) => org.disableSelling(premises.id, reason), keys, () => setDisabling(false))
  const canSwitch = canSwitchSelling(access(me), premises.id)
  const blockers = readiness.sellingBlockers.filter((b) => b.code !== 'selling_disabled')
  // The flag can stay on while the gate refuses sales (licence lapsed, PIC out of post…): never call that selling.
  const onButBlocked = premises.sellingEnabled && !readiness.ready
  return (
    <div className="grid gap-3 text-sm">
      <p className={onButBlocked ? 'font-medium text-[#bf000f]' : undefined}>
        {onButBlocked ? t('activation.sellingOnBlocked') : premises.sellingEnabled ? t('activation.sellingOn') : t('activation.sellingOff')}
        {premises.sellingChangedAt ? <span className="ml-2 text-xs font-normal text-muted-foreground">{t('activation.changedAt', { when: darTime(premises.sellingChangedAt) })}</span> : null}
      </p>
      {onButBlocked && blockers.length === 0 ? <p className="text-xs">{t('activation.seeItemsAbove')}</p> : null}
      {blockers.length ? (
        <div>
          {!onButBlocked ? <p className="text-xs text-muted-foreground">{t('activation.blockers')}</p> : null}
          <ul className="list-disc pl-5 text-xs">
            {blockers.map((b) => (
              <li key={b.code}>{labels.readiness(b.code)}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {canSwitch && !premises.sellingEnabled ? (
        <div>
          <Button size="sm" disabled={blockers.length > 0 || enable.isPending} onClick={() => enable.mutate(undefined)}>
            {t('activation.enable')}
          </Button>
        </div>
      ) : null}
      {canSwitch && premises.sellingEnabled && !disabling ? (
        <div>
          <Button size="sm" variant="outline" onClick={() => setDisabling(true)}>
            {t('activation.disable')}
          </Button>
        </div>
      ) : null}
      {disabling ? (
        <ReasonForm id="disable-reason" label={t('activation.disable')} onConfirm={(r) => disable.mutate(r)} onCancel={() => setDisabling(false)} pending={disable.isPending} error={disable.error} />
      ) : null}
      <ErrorAlert error={enable.error} />
    </div>
  )
}

/** The activation checklist (AC-03) with the action for each item, for those allowed to take it. */
export function ActivationSection({ premises }: { premises: Premises }) {
  const t = useT()
  const labels = useLabels()
  const me = useMe()
  const staff = access(me)
  const readiness = useQuery({ queryKey: ['readiness', premises.id], queryFn: () => org.readiness(premises.id) })
  // Only a Superintendent / PIC can be a verifier (Pharmacist credential); ask the API rather than guess.
  const holdsPicRole = staff.assignments.some((a) => a.role === 'Superintendent / PIC')
  const authority = useQuery({ queryKey: ['authority', premises.id], queryFn: () => org.authority(premises.id), enabled: holdsPicRole })
  const verifier = authority.data?.verifiesCredentials === true
  const picHere = rolesAtPremises(staff, premises.id).includes('Superintendent / PIC')

  const r = readiness.data
  const item = (key: ItemKey) => r?.items.find((i) => i.key === key)
  const panels: Record<ItemKey, ReactNode> = {
    licence: <LicencePanel premises={premises} verifier={verifier} picHere={picHere} />,
    pic: <PicPanel premises={premises} />,
    credential: <p className="text-xs text-muted-foreground">{t('activation.credentialNote')}</p>,
    selling: r ? <SellingPanel premises={premises} readiness={r} /> : null,
  }
  return (
    <Section
      title={t('activation.title')}
      intro={t('activation.intro')}
      actions={r ? <Badge tone={r.ready ? 'good' : 'warn'}>{r.ready ? t('activation.ready') : t('activation.notReady')}</Badge> : null}
    >
      {readiness.isPending ? <p className="text-sm text-muted-foreground">{t('common.loading')}</p> : null}
      <ErrorAlert error={readiness.error} />
      {r ? (
        <ul>
          {(['licence', 'pic', 'credential', 'selling'] as const).map((key) => {
            const i = item(key)
            // "Selling switched on" is ticked only when the premises can actually sell.
            const ready = key === 'selling' ? (i?.ready ?? false) && r.ready : (i?.ready ?? false)
            return (
              <Item key={key} ready={ready} label={t(`activation.item.${key}`)} problem={i?.code ? labels.readiness(i.code) : null}>
                {panels[key]}
              </Item>
            )
          })}
        </ul>
      ) : null}
    </Section>
  )
}
