import { canManageOrganizationStructure } from '@hola/rules'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Empty, ErrorAlert, onSubmit, Section, Table, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Field, SelectField } from '../components/ui/field.tsx'
import { Input } from '../components/ui/input.tsx'
import { useT } from '../i18n/index.ts'
import { useLabels } from '../lib/labels.ts'
import { licenceTone, org, type LegalEntity, type Warehouse } from '../lib/org.ts'
import { access, useMe } from '../lib/premises.tsx'
import { LocationsSection } from './locations.tsx'

const LEGAL_ENTITIES = ['legal-entities']
const WAREHOUSES = ['warehouses']

function LegalEntityRow({ entity, canManage }: { entity: LegalEntity; canManage: boolean }) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [legalName, setLegalName] = useState(entity.legalName)
  const [tin, setTin] = useState(entity.tin ?? '')
  const save = useChange(() => org.updateLegalEntity(entity.id, { legalName: legalName.trim(), tin: tin.trim() || null }), [LEGAL_ENTITIES], () => setEditing(false))
  if (editing)
    return (
      <tr>
        <td colSpan={3}>
          <form className="flex flex-wrap items-end gap-2" onSubmit={onSubmit(() => save.mutate(undefined))}>
            <Input aria-label={t('org.legalName')} className="h-8 w-56" required maxLength={200} value={legalName} onChange={(e) => setLegalName(e.target.value)} />
            <Input aria-label={t('org.tin')} className="h-8 w-36" maxLength={40} value={tin} onChange={(e) => setTin(e.target.value)} />
            <Button size="sm" type="submit" disabled={save.isPending}>
              {t('common.save')}
            </Button>
            <Button size="sm" type="button" variant="outline" onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </Button>
          </form>
          <ErrorAlert error={save.error} />
        </td>
      </tr>
    )
  return (
    <tr>
      <td>{entity.legalName}</td>
      <td>{entity.tin ?? '—'}</td>
      {canManage ? (
        <td>
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            {t('common.edit')}
          </Button>
        </td>
      ) : null}
    </tr>
  )
}

function LegalEntities({ canManage }: { canManage: boolean }) {
  const t = useT()
  const list = useQuery({ queryKey: LEGAL_ENTITIES, queryFn: org.legalEntities })
  const [adding, setAdding] = useState(false)
  const [legalName, setLegalName] = useState('')
  const [tin, setTin] = useState('')
  const add = useChange(() => org.createLegalEntity({ legalName: legalName.trim(), tin: tin.trim() || null }), [LEGAL_ENTITIES], () => {
    setAdding(false)
    setLegalName('')
    setTin('')
  })
  return (
    <Section
      title={t('org.legalEntities')}
      actions={
        canManage && !adding ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            {t('org.addLegalEntity')}
          </Button>
        ) : null
      }
    >
      <ErrorAlert error={list.error} />
      {list.data?.length === 0 ? <Empty /> : null}
      {list.data?.length ? (
        <Table>
          <thead>
            <tr>
              <th>{t('org.legalName')}</th>
              <th>{t('org.tin')}</th>
              {canManage ? <th aria-hidden /> : null}
            </tr>
          </thead>
          <tbody>
            {list.data.map((e) => (
              <LegalEntityRow key={e.id} entity={e} canManage={canManage} />
            ))}
          </tbody>
        </Table>
      ) : null}
      {adding ? (
        <form className="mt-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-[2fr_1fr_auto] sm:items-end" onSubmit={onSubmit(() => add.mutate(undefined))}>
          <Field id="le-name" label={t('org.legalName')} required maxLength={200} value={legalName} onChange={(e) => setLegalName(e.target.value)} />
          <Field id="le-tin" label={`${t('org.tin')} (${t('common.optional')})`} maxLength={40} value={tin} onChange={(e) => setTin(e.target.value)} />
          <div className="flex gap-2">
            <Button type="submit" disabled={add.isPending}>
              {t('common.add')}
            </Button>
            <Button type="button" variant="outline" onClick={() => setAdding(false)}>
              {t('common.cancel')}
            </Button>
          </div>
          <div className="sm:col-span-3">
            <ErrorAlert error={add.error} />
          </div>
        </form>
      ) : null}
    </Section>
  )
}

function WarehouseRow({ warehouse, entities, canManage, open, onToggle }: { warehouse: Warehouse; entities: LegalEntity[]; canManage: boolean; open: boolean; onToggle: () => void }) {
  const t = useT()
  const labels = useLabels()
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(warehouse.name)
  const save = useChange(() => org.updateWarehouse(warehouse.id, { name: name.trim() }), [WAREHOUSES], () => setRenaming(false))
  return (
    <tr>
      <td>
        {renaming ? (
          <form className="flex flex-wrap gap-2" onSubmit={onSubmit(() => save.mutate(undefined))}>
            <Input aria-label={t('org.warehouseName')} className="h-8 w-48" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
            <Button size="sm" type="submit" disabled={save.isPending}>
              {t('common.save')}
            </Button>
            <Button size="sm" type="button" variant="outline" onClick={() => setRenaming(false)}>
              {t('common.cancel')}
            </Button>
          </form>
        ) : (
          warehouse.name
        )}
        <ErrorAlert error={save.error} />
      </td>
      <td>{entities.find((e) => e.id === warehouse.legalEntityId)?.legalName ?? '—'}</td>
      <td>
        <Badge tone={licenceTone(warehouse.authorizationStatus)}>{labels.licence(warehouse.authorizationStatus)}</Badge>
      </td>
      <td className="whitespace-nowrap">
        <Button size="sm" variant="ghost" aria-expanded={open} onClick={onToggle}>
          {t('locations.title')}
        </Button>
        {canManage && !renaming ? (
          <Button size="sm" variant="ghost" onClick={() => setRenaming(true)}>
            {t('locations.rename')}
          </Button>
        ) : null}
      </td>
    </tr>
  )
}

function Warehouses({ canManage }: { canManage: boolean }) {
  const t = useT()
  const list = useQuery({ queryKey: WAREHOUSES, queryFn: org.warehouses })
  const entities = useQuery({ queryKey: LEGAL_ENTITIES, queryFn: org.legalEntities })
  const [open, setOpen] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [legalEntityId, setLegalEntityId] = useState('')
  const add = useChange(() => org.createWarehouse({ legalEntityId, name: name.trim() }), [WAREHOUSES], () => {
    setAdding(false)
    setName('')
  })
  const opened = list.data?.find((w) => w.id === open)
  return (
    <>
      <Section
        title={t('org.warehouses')}
        intro={t('org.warehouseNote')}
        actions={
          canManage && !adding ? (
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
              {t('org.addWarehouse')}
            </Button>
          ) : null
        }
      >
        <ErrorAlert error={list.error} />
        {list.data?.length === 0 ? <Empty /> : null}
        {list.data?.length ? (
          <Table>
            <thead>
              <tr>
                <th>{t('org.warehouseName')}</th>
                <th>{t('org.legalEntity')}</th>
                <th>{t('org.authorization')}</th>
                <th aria-hidden />
              </tr>
            </thead>
            <tbody>
              {list.data.map((w) => (
                <WarehouseRow key={w.id} warehouse={w} entities={entities.data ?? []} canManage={canManage} open={open === w.id} onToggle={() => setOpen(open === w.id ? null : w.id)} />
              ))}
            </tbody>
          </Table>
        ) : null}
        {adding ? (
          entities.data?.length ? (
            <form className="mt-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={onSubmit(() => add.mutate(undefined))}>
              <Field id="wh-name" label={t('org.warehouseName')} required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
              <SelectField id="wh-le" label={t('org.legalEntity')} required value={legalEntityId} onChange={(e) => setLegalEntityId(e.target.value)}>
                <option value="" disabled>
                  —
                </option>
                {entities.data.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.legalName}
                  </option>
                ))}
              </SelectField>
              <div className="flex gap-2">
                <Button type="submit" disabled={add.isPending || !legalEntityId}>
                  {t('common.add')}
                </Button>
                <Button type="button" variant="outline" onClick={() => setAdding(false)}>
                  {t('common.cancel')}
                </Button>
              </div>
              <div className="sm:col-span-3">
                <ErrorAlert error={add.error} />
              </div>
            </form>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">{t('org.needLegalEntity')}</p>
          )
        ) : null}
      </Section>
      {opened ? <LocationsSection where={{ warehouseId: opened.id }} canManage={canManage} intro={opened.name} /> : null}
    </>
  )
}

export function OrganizationSetup() {
  const me = useMe()
  const canManage = canManageOrganizationStructure(access(me))
  return (
    <div className="grid gap-5">
      <LegalEntities canManage={canManage} />
      <Warehouses canManage={canManage} />
    </div>
  )
}
