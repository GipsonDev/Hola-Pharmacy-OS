/**
 * Postgres sync store and loaders (Phase 1 Step 1.3). Everything runs inside withTenant(), so
 * row-level security applies. The client is shared with Drizzle (pass-through date and JSON
 * converters): JSON goes in as text with ::jsonb and comes back as text to parse.
 */
import { withTenant, type Sql } from '@hola/db'
import type { AppRole, Premises, ProfessionalCredential } from '@hola/domain'
import type { ActorFacts } from '@hola/rules'
import { EVENT_ID_REUSED, type SyncOutcome } from './service.ts'
import type { SyncStore } from './store.ts'

const json = (v: unknown) => JSON.stringify(v)
const parse = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T))
const day = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10))

export function postgresSyncStore(sql: Sql): SyncStore {
  return {
    async record(e, decide) {
      return withTenant(sql, e.organizationId, async (tx) => {
        // One terminal's events are decided one at a time, so two batches cannot both miss a gap.
        await tx`select pg_advisory_xact_lock(hashtextextended(${e.terminalId}::text, 0::bigint))`

        // Claim first (condition a): the row exists, as pending, before any check runs.
        const claimed = await tx`
          insert into offline_sync_events (event_id, organization_id, terminal_id, sequence, schema_version, event_type,
            payload, status, outcome, premises_id, actor_user_id, occurred_at, synced_by_user_id)
          values (${e.eventId}, ${e.organizationId}, ${e.terminalId}, ${e.sequence}, ${e.schemaVersion}, ${e.eventType},
            ${json(e.payload)}::jsonb, 'pending', '{}'::jsonb, ${e.premisesId}, ${e.actorUserId}, ${e.occurredAt}::timestamptz,
            ${e.syncedByUserId})
          on conflict (organization_id, event_id) do nothing
          returning event_id`
        if (claimed.length === 0) {
          // Same id: a true repeat only if it is the same event; otherwise keep it as a conflict for review.
          const [stored] = await tx`
            select outcome, (terminal_id = ${e.terminalId} and sequence = ${e.sequence} and payload = ${json(e.payload)}::jsonb) as same
            from offline_sync_events where organization_id = ${e.organizationId} and event_id = ${e.eventId}`
          if (stored!.same === true) return { outcome: parse<SyncOutcome>(stored!.outcome), duplicate: true }
          // A retry of the same conflicting event gets the same answer and adds no second review item
          // (the per-terminal lock above makes this check race-free for one terminal).
          const [already] = await tx`
            select 1 from offline_sync_conflicts
            where organization_id = ${e.organizationId} and event_id = ${e.eventId} and terminal_id = ${e.terminalId}
              and sequence = ${e.sequence} and payload = ${json(e.payload)}::jsonb
            limit 1`
          if (!already) await tx`
            insert into offline_sync_conflicts (organization_id, event_id, terminal_id, sequence, payload, reason, synced_by_user_id)
            values (${e.organizationId}, ${e.eventId}, ${e.terminalId}, ${e.sequence}, ${json(e.payload)}::jsonb, ${EVENT_ID_REUSED}, ${e.syncedByUserId})`
          return { outcome: { status: 'review_required', reasons: [EVENT_ID_REUSED] }, duplicate: false }
        }

        const [facts] = await tx`
          select coalesce(max(sequence), 0)::bigint as last_sequence,
                 coalesce(bool_or(sequence = ${e.sequence}), false) as reused,
                 to_char(max(occurred_at) filter (where sequence < ${e.sequence}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as latest_earlier
          from offline_sync_events
          where terminal_id = ${e.terminalId} and event_id <> ${e.eventId} and status <> 'rejected'`
        const outcome = decide({
          lastSequence: Number(facts!.last_sequence),
          sequenceReused: facts!.reused === true,
          latestEarlierOccurredAt: (facts!.latest_earlier as string | null) ?? null,
        })
        await tx`
          update offline_sync_events set status = ${outcome.status}, outcome = ${json(outcome)}::jsonb
          where organization_id = ${e.organizationId} and event_id = ${e.eventId}`
        return { outcome, duplicate: false }
      })
    },
  }
}

export function syncLoaders(sql: Sql) {
  return {
    async premises(organizationId: string, premisesId: string): Promise<Premises | undefined> {
      const [p] = await withTenant(
        sql,
        organizationId,
        (tx) => tx`select id, organization_id, name, code, category::text, status, licence_status::text, licence_expiry, pic_assignment, pic_user_id, selling_enabled
                   from premises where id = ${premisesId}`,
      )
      if (!p) return undefined
      return {
        id: p.id,
        organizationId: p.organization_id,
        name: p.name,
        code: p.code,
        category: p.category,
        status: p.status,
        licenceStatus: p.licence_status,
        licenceExpiry: day(p.licence_expiry),
        picAssignment: p.pic_assignment ?? null,
        picUserId: p.pic_user_id ?? null,
        sellingEnabled: p.selling_enabled === true || p.selling_enabled === 't',
      } as Premises
    },

    /** When the terminal was enrolled, as ISO-8601 UTC (null if never). */
    async terminalEnrolledAt(organizationId: string, terminalId: string): Promise<string | null> {
      const [t] = await withTenant(
        sql,
        organizationId,
        (tx) => tx`select to_char(enrolled_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as enrolled_at from terminals where id = ${terminalId}`,
      )
      return (t?.enrolled_at as string | null | undefined) ?? null
    },

    async credentials(organizationId: string, premisesId: string): Promise<ProfessionalCredential[]> {
      const rows = await withTenant(
        sql,
        organizationId,
        (tx) => tx`select user_id, premises_id, designation, status, expiry from professional_credentials where premises_id = ${premisesId}`,
      )
      return rows.map((r) => ({ userId: r.user_id, premisesId: r.premises_id, designation: r.designation, status: r.status, expiry: day(r.expiry)! }))
    },

    /** The actor as they were at occurredAt: membership, status from the history, assignments. */
    async actor(organizationId: string, actorUserId: string, occurredAt: string): Promise<ActorFacts> {
      return withTenant(sql, organizationId, async (tx) => {
        const [user] = await tx`select id from users where id = ${actorUserId}` // RLS: another organization's user is invisible
        if (!user) return { inOrganization: false, statusAtOccurredAt: null, assignments: [] }
        const [status] = await tx`
          select status from user_status_changes
          where user_id = ${actorUserId} and changed_at <= ${occurredAt}::timestamptz
          order by changed_at desc limit 1`
        const assignments = await tx`select role::text as role, premises_id, effective_from, effective_to from role_assignments where user_id = ${actorUserId}`
        return {
          inOrganization: true,
          statusAtOccurredAt: (status?.status as 'Active' | 'Suspended' | undefined) ?? null,
          assignments: assignments.map((a) => ({
            role: a.role as AppRole,
            premisesId: (a.premises_id as string | null) ?? null,
            effectiveFrom: day(a.effective_from)!,
            effectiveTo: day(a.effective_to),
          })),
        }
      })
    },
  }
}

export type SyncLoaders = ReturnType<typeof syncLoaders>
