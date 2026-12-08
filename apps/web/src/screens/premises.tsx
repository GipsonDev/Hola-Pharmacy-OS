import { PREMISES_CATEGORIES, type PremisesCategory } from '@hola/domain'
import { canCreatePremises, canEditPremises, canManageLocationsAt, canManageObligations } from '@hola/rules'
import { useQueries, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { Empty, ErrorAlert, onSubmit, Section, Table, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Field, SelectField } from '../components/ui/field.tsx'
import { useT } from '../i18n/index.ts'
import { useLabels } from '../lib/labels.ts'
import { licenceTone, org, PREMISES_LIST, premisesKeys, type Premises } from '../lib/org.ts'
import { access, useMe } from '../lib/premises.tsx'
import { ActivationSection } from './activation.tsx'
import { RangeSection } from './assortment.tsx'
import { LocationsSection } from './locations.tsx'
import { RegisterSection } from './register.tsx'

function AddPremises({ onDone }: { onDone: () => void }) {
  const t = useT()
  const labels = useLabels()
  const entities = useQuery({ queryKey: ['legal-entities'], queryFn: org.legalEntities })
  const [legalEntityId, setLegalEntityId] = useState('')
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [category, setCategory] = useState<PremisesCategory>('Retail Pharmacy')
  const [region, setRegion] = useState('')
  const add = useChange(
    () => org.createPremises({ legalEntityId, code: code.trim(), name: name.trim(), category, region: region.trim() || null }),
    [PREMISES_LIST, ['premises', 'mine']],
    onDone,
  )
  if (entities.data?.length === 0) return <p className="mt-3 text-sm text-muted-foreground">{t('org.needLegalEntity')}</p>
  return (
    <form className="mt-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-2" onSubmit={onSubmit(() => add.mutate(undefined))}>
      <p className="text-sm sm:col-span-2">{t('premisesList.newNote')}</p>
      <SelectField id="p-le" label={t('org.legalEntity')} required value={legalEntityId} onChange={(e) => setLegalEntityId(e.target.value)}>
        <option value="" disabled>
          —
        </option>
        {entities.data?.map((e) => (
          <option key={e.id} value={e.id}>
            {e.legalName}
          </option>
        ))}
      </SelectField>
      <SelectField id="p-category" label={t('premisesList.category')} value={category} onChange={(e) => setCategory(e.target.value as PremisesCategory)}>
        {PREMISES_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {labels.category(c)}
          </option>
        ))}
      </SelectField>
      <Field id="p-code" label={t('premisesList.code')} hint={t('premisesList.codeHint')} required pattern="[A-Za-z0-9\-]{2,20}" value={code} onChange={(e) => setCode(e.target.value)} />
      <Field id="p-name" label={t('premisesList.name')} required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      <Field id="p-region" label={`${t('premisesList.region')} (${t('common.optional')})`} maxLength={80} value={region} onChange={(e) => setRegion(e.target.value)} />
      <div className="flex items-end gap-2">
        <Button type="submit" disabled={add.isPending || !legalEntityId}>
          {t('premisesList.add')}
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

/** "On" only when the premises can sell; on but blocked is a warning; unknown yet shows nothing green. */
function SellingBadge({ premises, ready }: { premises: Premises; ready: boolean | undefined }) {
  const t = useT()
  if (!premises.sellingEnabled) return <Badge>{t('premisesList.sellingOff')}</Badge>
  if (ready === undefined) return <Badge>…</Badge>
  return ready ? <Badge tone="good">{t('premisesList.sellingOn')}</Badge> : <Badge tone="bad">{t('premisesList.sellingBlocked')}</Badge>
}

export function PremisesList() {
  const t = useT()
  const labels = useLabels()
  const me = useMe()
  const list = useQuery({ queryKey: PREMISES_LIST, queryFn: org.premisesList })
  // Whether each premises can really sell: the flag alone can stay on after the gate closes (compliance review, 1.8B).
  const readinessQueries = useQueries({
    queries: (list.data ?? []).filter((p) => p.sellingEnabled).map((p) => ({ queryKey: ['readiness', p.id], queryFn: () => org.readiness(p.id) })),
  })
  const readiness: Record<string, boolean | undefined> = Object.fromEntries(readinessQueries.flatMap((q) => (q.data ? [[q.data.premisesId, q.data.ready]] : [])))
  const [adding, setAdding] = useState(false)
  const canAdd = canCreatePremises(access(me))
  return (
    <Section
      title={t('nav.premises')}
      actions={
        canAdd && !adding ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            {t('premisesList.add')}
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
              <th>{t('premisesList.code')}</th>
              <th>{t('premisesList.name')}</th>
              <th>{t('premisesList.category')}</th>
              <th>{t('premisesList.licence')}</th>
              <th>{t('premisesList.selling')}</th>
              <th aria-hidden />
            </tr>
          </thead>
          <tbody>
            {list.data.map((p) => (
              <tr key={p.id}>
                <td className="font-medium">{p.code}</td>
                <td>
                  {p.name}
                  {p.status === 'Inactive' ? <Badge className="ml-2">{t('premisesList.inactive')}</Badge> : null}
                </td>
                <td>{labels.category(p.category)}</td>
                <td>
                  <Badge tone={licenceTone(p.licenceStatus)}>{labels.licence(p.licenceStatus)}</Badge>
                </td>
                <td>
                  <SellingBadge premises={p} ready={readiness[p.id]} />
                </td>
                <td>
                  <Link to="/premises/$premisesId" params={{ premisesId: p.id }} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
                    {t('common.open')}
                    <span className="sr-only">
                      {' '}
                      {p.code} · {p.name}
                    </span>
                    <ChevronRight aria-hidden className="size-4" />
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {adding ? <AddPremises onDone={() => setAdding(false)} /> : null}
    </Section>
  )
}

function DetailsSection({ premises, canEdit, isOwner }: { premises: Premises; canEdit: boolean; isOwner: boolean }) {
  const t = useT()
  const labels = useLabels()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(premises.name)
  const [region, setRegion] = useState(premises.region ?? '')
  const [licenceNumber, setLicenceNumber] = useState(premises.licenceNumber ?? '')
  const [licenceExpiry, setLicenceExpiry] = useState(premises.licenceExpiry ?? '')
  const [status, setStatus] = useState(premises.status)
  const start = () => {
    setName(premises.name)
    setRegion(premises.region ?? '')
    setLicenceNumber(premises.licenceNumber ?? '')
    setLicenceExpiry(premises.licenceExpiry ?? '')
    setStatus(premises.status)
    setEditing(true)
  }
  const save = useChange(
    () => {
      // Only what changed: an unchanged licence must not be sent back for verification.
      const b: Parameters<typeof org.updatePremises>[1] = {}
      if (name.trim() !== premises.name) b.name = name.trim()
      if ((region.trim() || null) !== premises.region) b.region = region.trim() || null
      if ((licenceNumber.trim() || null) !== premises.licenceNumber) b.licenceNumber = licenceNumber.trim() || null
      if ((licenceExpiry || null) !== premises.licenceExpiry) b.licenceExpiry = licenceExpiry || null
      if (isOwner && status !== premises.status) b.status = status
      // Nothing changed: no request, so no empty "updated" record in the audit log (security review, 1.8B).
      if (Object.keys(b).length === 0) return Promise.resolve(premises)
      return org.updatePremises(premises.id, b)
    },
    premisesKeys(premises.id),
    () => setEditing(false),
  )
  const rows: Array<[string, string]> = [
    [t('premisesList.name'), premises.name],
    [t('premisesList.category'), labels.category(premises.category)],
    [t('premisesList.region'), premises.region ?? '—'],
    [t('premisesDetail.licenceNumber'), premises.licenceNumber ?? '—'],
    [t('premisesDetail.licenceExpiry'), premises.licenceExpiry ?? '—'],
    [t('premisesList.status'), premises.status === 'Active' ? t('premisesList.active') : t('premisesList.inactive')],
  ]
  return (
    <Section
      title={t('premisesDetail.details')}
      actions={
        canEdit && !editing ? (
          <Button size="sm" variant="outline" onClick={start}>
            {t('common.edit')}
          </Button>
        ) : null
      }
    >
      {editing ? (
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={onSubmit(() => save.mutate(undefined))}>
          <Field id="d-name" label={t('premisesList.name')} required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          <Field id="d-region" label={`${t('premisesList.region')} (${t('common.optional')})`} maxLength={80} value={region} onChange={(e) => setRegion(e.target.value)} />
          <Field id="d-licence" label={t('premisesDetail.licenceNumber')} maxLength={60} value={licenceNumber} onChange={(e) => setLicenceNumber(e.target.value)} />
          <Field id="d-expiry" label={t('premisesDetail.licenceExpiry')} type="date" value={licenceExpiry} onChange={(e) => setLicenceExpiry(e.target.value)} />
          {isOwner ? (
            <SelectField id="d-status" label={t('premisesList.status')} value={status} onChange={(e) => setStatus(e.target.value as Premises['status'])}>
              <option value="Active">{t('premisesList.active')}</option>
              <option value="Inactive">{t('premisesList.inactive')}</option>
            </SelectField>
          ) : (
            <p className="self-end text-xs text-muted-foreground">{t('premisesDetail.statusOwnerOnly')}</p>
          )}
          {premises.licenceStatus === 'Verified' ? <p className="text-sm text-[#b75000] sm:col-span-2">{t('premisesDetail.reverifyWarning')}</p> : null}
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" disabled={save.isPending}>
              {t('common.save')}
            </Button>
            <Button type="button" variant="outline" onClick={() => setEditing(false)}>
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
        </dl>
      )}
    </Section>
  )
}

export function PremisesDetail({ premisesId }: { premisesId: string }) {
  const t = useT()
  const me = useMe()
  const staff = access(me)
  const premises = useQuery({ queryKey: ['premises', premisesId], queryFn: () => org.premises(premisesId) })
  if (premises.isPending) return <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
  if (premises.isError) return <ErrorAlert error={premises.error} />
  const p = premises.data
  return (
    <div className="grid gap-5">
      <div>
        <Link to="/premises" className="text-xs text-muted-foreground hover:underline">
          ← {t('nav.premises')}
        </Link>
        <h2 className="mt-1 text-xl font-semibold">
          {p.code} · {p.name}
        </h2>
      </div>
      <ActivationSection premises={p} />
      <div className="grid gap-5 xl:grid-cols-2">
        <DetailsSection premises={p} canEdit={canEditPremises(staff, p.id)} isOwner={me.roles.includes('Owner')} />
        <LocationsSection where={{ premisesId: p.id }} canManage={canManageLocationsAt(staff, { premisesId: p.id })} />
      </div>
      <RangeSection premises={p} />
      {canManageObligations(staff, p.id) ? <RegisterSection premises={p} /> : null}
    </div>
  )
}
