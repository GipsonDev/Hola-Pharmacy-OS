import { LOCATION_KINDS, type LocationKind } from '@hola/domain'
import { locationMustBeNonSellable, locationSellableByDefault } from '@hola/rules'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Empty, ErrorAlert, onSubmit, Section, Table, useChange } from '../components/section.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Field, SelectField } from '../components/ui/field.tsx'
import { Input } from '../components/ui/input.tsx'
import { useT } from '../i18n/index.ts'
import { useLabels } from '../lib/labels.ts'
import { org, type StockLocation } from '../lib/org.ts'

type Where = { premisesId: string } | { warehouseId: string }
const keyOf = (where: Where) => ['locations', 'premisesId' in where ? where.premisesId : where.warehouseId]
const ruleWhere = (where: Where) => ('premisesId' in where ? { premisesId: where.premisesId } : { warehouseId: where.warehouseId })

function LocationRow({ location, where, canManage }: { location: StockLocation; where: Where; canManage: boolean }) {
  const t = useT()
  const labels = useLabels()
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(location.name)
  const neverSells = locationMustBeNonSellable({ ...ruleWhere(where), kind: location.kind })
  const change = useChange((b: { name?: string; sellable?: boolean }) => org.updateLocation(location.id, b), [keyOf(where)], () => setRenaming(false))
  return (
    <tr>
      <td>
        {renaming ? (
          <form className="flex flex-wrap gap-2" onSubmit={onSubmit(() => change.mutate({ name: name.trim() }))}>
            <Input aria-label={t('locations.name')} className="h-8 w-44" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
            <Button size="sm" type="submit" disabled={change.isPending}>
              {t('common.save')}
            </Button>
            <Button size="sm" type="button" variant="outline" onClick={() => setRenaming(false)}>
              {t('common.cancel')}
            </Button>
          </form>
        ) : (
          location.name
        )}
        {change.isError ? <ErrorAlert error={change.error} /> : null}
      </td>
      <td>{labels.locationKind(location.kind)}</td>
      <td>
        {neverSells ? (
          <Badge>{t('locations.neverSells')}</Badge>
        ) : (
          <Badge tone={location.sellable ? 'good' : 'neutral'}>{location.sellable ? t('common.yes') : t('common.no')}</Badge>
        )}
      </td>
      {canManage ? (
        <td className="whitespace-nowrap">
          {!renaming ? (
            <Button size="sm" variant="ghost" onClick={() => setRenaming(true)}>
              {t('locations.rename')}
            </Button>
          ) : null}
          {!neverSells ? (
            <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => change.mutate({ sellable: !location.sellable })}>
              {location.sellable ? t('locations.makeNonSellable') : t('locations.makeSellable')}
            </Button>
          ) : null}
        </td>
      ) : null}
    </tr>
  )
}

function AddLocation({ where, onDone }: { where: Where; onDone: () => void }) {
  const t = useT()
  const labels = useLabels()
  const [name, setName] = useState('')
  const [kind, setKind] = useState<LocationKind>('Store')
  const add = useChange(() => org.createLocation({ ...where, name: name.trim(), kind }), [keyOf(where)], onDone)
  const sellsByDefault = locationSellableByDefault({ ...ruleWhere(where), kind })
  return (
    <form className="mt-3 grid gap-3 rounded-lg border border-input p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={onSubmit(() => add.mutate(undefined))}>
      <Field id="location-name" label={t('locations.name')} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      <SelectField id="location-kind" label={t('locations.kind')} value={kind} onChange={(e) => setKind(e.target.value as LocationKind)}>
        {LOCATION_KINDS.map((k) => (
          <option key={k} value={k}>
            {labels.locationKind(k)}
          </option>
        ))}
      </SelectField>
      <div className="flex gap-2">
        <Button type="submit" disabled={add.isPending}>
          {t('common.add')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground sm:col-span-3">
        {t('locations.sellable')}: {sellsByDefault ? t('common.yes') : t('common.no')}
        {kind === 'Receiving bay' ? ` · ${t('locations.receivingNote')}` : ''}
      </p>
      <div className="sm:col-span-3">
        <ErrorAlert error={add.error} />
      </div>
    </form>
  )
}

/** The stock locations of a premises or a warehouse. Who may change them is the API's call; `canManage` only hides the buttons. */
export function LocationsSection({ where, canManage, intro }: { where: Where; canManage: boolean; intro?: string }) {
  const t = useT()
  const [adding, setAdding] = useState(false)
  const list = useQuery({ queryKey: keyOf(where), queryFn: () => org.locations(where) })
  return (
    <Section
      title={t('locations.title')}
      {...(intro ? { intro } : {})}
      actions={
        canManage && !adding ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            {t('locations.add')}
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
              <th>{t('locations.name')}</th>
              <th>{t('locations.kind')}</th>
              <th>{t('locations.sellable')}</th>
              {canManage ? <th aria-hidden /> : null}
            </tr>
          </thead>
          <tbody>
            {list.data.map((l) => (
              <LocationRow key={l.id} location={l} where={where} canManage={canManage} />
            ))}
          </tbody>
        </Table>
      ) : null}
      {adding ? <AddLocation where={where} onDone={() => setAdding(false)} /> : null}
    </Section>
  )
}
