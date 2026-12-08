import { canSelectPremises, premisesChoice, type StaffAccess } from '@hola/rules'
import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { createContext, useContext, useState, type ReactNode } from 'react'
import { fetchPremises, type Me, type PremisesSummary } from './api.ts'
import { meQuery } from './session.ts'

/**
 * The premises the back office is working at. Staff pick only among their assigned premises
 * (the API returns only those, and refuses others: AC-02); with one, the choice is fixed.
 */
export type PremisesState = {
  options: PremisesSummary[]
  selected: PremisesSummary | null
  locked: boolean
  loading: boolean
  select: (id: string) => void
}

const PremisesContext = createContext<PremisesState | null>(null)

const storageKey = (userId: string) => `hola.premises.${userId}`
const remembered = (userId: string): string | null => {
  try {
    return globalThis.localStorage?.getItem(storageKey(userId)) ?? null
  } catch {
    return null
  }
}

export const access = (me: Me): StaffAccess => ({ userId: me.user.id, assignments: me.assignments })

/** The signed-in person, inside the shell (its route guard has already loaded them). */
export function useMe(): Me {
  const { data } = useSuspenseQuery(meQuery)
  if (!data) throw new Error('useMe outside the signed-in shell')
  return data
}

export function PremisesProvider({ me, children }: { me: Me; children: ReactNode }) {
  const staff = access(me)
  const choice = premisesChoice(staff)
  const list = useQuery({ queryKey: ['premises', 'mine'], queryFn: fetchPremises, enabled: choice.kind !== 'none' })
  const [picked, setPicked] = useState<string | null>(() => remembered(me.user.id))

  const options = (list.data ?? []).filter(
    (p) => canSelectPremises(staff, p.id) && (choice.kind !== 'assigned' || choice.premisesIds.includes(p.id)),
  )
  const selected = options.find((p) => p.id === picked) ?? (options.length === 1 ? options[0]! : null)
  const locked = choice.kind === 'none' || (choice.kind === 'assigned' && options.length <= 1)

  const select = (id: string) => {
    if (!options.some((p) => p.id === id)) return
    setPicked(id)
    try {
      globalThis.localStorage?.setItem(storageKey(me.user.id), id)
    } catch {
      // Not remembered in private browsing; still selected for this visit.
    }
  }

  return (
    <PremisesContext.Provider value={{ options, selected, locked, loading: list.isPending && choice.kind !== 'none', select }}>
      {children}
    </PremisesContext.Provider>
  )
}

export function usePremises(): PremisesState {
  const v = useContext(PremisesContext)
  if (!v) throw new Error('usePremises outside PremisesProvider')
  return v
}
