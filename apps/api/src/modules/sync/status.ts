import type { TransactionSql } from '@hola/db'

export type TerminalSyncTime = {
  terminalId: string
  registerCode: string
  label: string
  /** When the server last received an event from this terminal (UTC ISO); null if never. */
  lastSyncedAt: string | null
}

/**
 * The active terminals at a premises with when each last synced: the time the server last received an offline
 * event from it. A terminal that made no sale sends nothing, so an old time is a warning to check, not proof that
 * sales are waiting. Runs in the caller's tenant transaction (RLS).
 */
export async function terminalSyncTimes(t: TransactionSql, premisesId: string): Promise<TerminalSyncTime[]> {
  const rows = await t`select k.id, k.register_code, k.label,
      to_char((select max(e.received_at) from offline_sync_events e where e.organization_id = k.organization_id and e.terminal_id = k.id)
              at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_synced_at
    from terminals k where k.premises_id = ${premisesId} and k.status = 'active' order by k.register_code`
  return rows.map((r) => ({
    terminalId: r.id as string,
    registerCode: r.register_code as string,
    label: r.label as string,
    lastSyncedAt: (r.last_synced_at as string | null) ?? null,
  }))
}
