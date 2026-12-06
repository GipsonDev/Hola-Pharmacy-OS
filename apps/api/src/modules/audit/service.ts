/**
 * Minimal audit service with a per-organization hash chain (spec §14.3, AC-27). Brought forward
 * from Phase 1 Step 1.7 for Step 1.4 (decided 6 Dec 2026); Step 1.7 adds the rest (verification
 * endpoint, reason codes, exports).
 *
 * Each record stores the previous record's hash and a SHA-256 over its own canonical content, so
 * any edit, removal or reordering breaks the chain. Before/after states are stored as hashes only,
 * which is pseudonymous, not anonymous: a state with few possible values (a status, a TIN, a PIC
 * name) can be confirmed by guessing and hashing. Keyed hashing (HMAC) is a Step 1.7 decision
 * (docs/backlog.md). Records are appended in the SAME transaction as the change
 * they describe, under a per-organization lock, so the chain has one order.
 *
 * The client is shared with Drizzle (pass-through converters): timestamps go in and come back as
 * ISO-8601 UTC text, so the hash input is exactly what is stored.
 */
import { createHash } from 'node:crypto'
import type { TransactionSql } from '@hola/db'
import type { AppRole } from '@hola/domain'

export type AuditEntry = {
  actorUserId: string
  actorRole: AppRole | null
  premisesId?: string | null
  action: string
  entityType: string
  entityId: string
  reason?: string | null
  correlationId?: string | null
  before?: unknown
  after?: unknown
}

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`
const GENESIS = '0'.repeat(64)

/** JSON with sorted keys, so the same content always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object')
    return `{${Object.keys(value as object)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(',')}}`
  return JSON.stringify(value)
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const stateHash = (state: unknown) => (state === undefined ? null : sha256(canonicalJson(state)))

type ChainFields = {
  organizationId: string
  chainPosition: number
  previousHash: string
  occurredAt: string
  actorUserId: string
  actorRole: string | null
  premisesId: string | null
  action: string
  entityType: string
  entityId: string
  reason: string | null
  correlationId: string | null
  beforeHash: string | null
  afterHash: string | null
}
const recordHash = (f: ChainFields) => sha256(canonicalJson(f))

/** Appends one record to the organization's chain, inside the caller's transaction. */
export async function appendAudit(tx: TransactionSql, organizationId: string, entry: AuditEntry): Promise<{ chainPosition: number; recordHash: string }> {
  await tx`select pg_advisory_xact_lock(hashtextextended(${'audit:' + organizationId}::text, 0::bigint))`
  const [last] = await tx`
    select chain_position, record_hash from audit_events
    where organization_id = ${organizationId} order by chain_position desc limit 1`
  // clock_timestamp(), read after the lock: now() is the transaction's start, which could put a later
  // chain position before an earlier one in time when two changes wait on the lock.
  const [{ now }] = (await tx`select to_char(clock_timestamp() at time zone 'UTC', ${ISO.slice(1, -1)}) as now`) as unknown as [{ now: string }]
  const fields: ChainFields = {
    organizationId,
    chainPosition: last ? Number(last.chain_position) + 1 : 1,
    previousHash: (last?.record_hash as string | undefined) ?? GENESIS,
    occurredAt: now,
    actorUserId: entry.actorUserId,
    actorRole: entry.actorRole,
    premisesId: entry.premisesId ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    reason: entry.reason ?? null,
    correlationId: entry.correlationId ?? null,
    beforeHash: stateHash(entry.before),
    afterHash: stateHash(entry.after),
  }
  const hash = recordHash(fields)
  await tx`
    insert into audit_events (organization_id, chain_position, previous_hash, record_hash, occurred_at, actor_user_id, actor_role,
      premises_id, action, entity_type, entity_id, reason, correlation_id, before_hash, after_hash)
    values (${organizationId}, ${fields.chainPosition}, ${fields.previousHash}, ${hash}, ${fields.occurredAt}::timestamptz,
      ${fields.actorUserId}, ${fields.actorRole}::app_role, ${fields.premisesId}, ${fields.action}, ${fields.entityType},
      ${fields.entityId}, ${fields.reason}, ${fields.correlationId}, ${fields.beforeHash}, ${fields.afterHash})`
  return { chainPosition: fields.chainPosition, recordHash: hash }
}

/** The most recent record of an action on an entity (e.g. who imposed a suspension), or null. */
export async function lastAuditEvent(
  tx: TransactionSql,
  organizationId: string,
  where: { action: string; entityType: string; entityId: string },
): Promise<{ actorUserId: string; actorRole: AppRole | null } | null> {
  const [r] = await tx`
    select actor_user_id, actor_role::text as actor_role from audit_events
    where organization_id = ${organizationId} and action = ${where.action} and entity_type = ${where.entityType} and entity_id = ${where.entityId}
    order by chain_position desc limit 1`
  return r ? { actorUserId: r.actor_user_id as string, actorRole: (r.actor_role as AppRole | null) ?? null } : null
}

/** Recomputes the organization's chain; returns the first broken position, if any. */
export async function verifyAuditChain(tx: TransactionSql, organizationId: string): Promise<{ ok: true; length: number } | { ok: false; brokenAt: number }> {
  const rows = await tx`
    select chain_position, previous_hash, record_hash, to_char(occurred_at at time zone 'UTC', ${ISO.slice(1, -1)}) as occurred_at,
      actor_user_id, actor_role::text as actor_role, premises_id, action, entity_type, entity_id, reason, correlation_id, before_hash, after_hash
    from audit_events where organization_id = ${organizationId} order by chain_position`
  let previous = GENESIS
  let expected = 1
  for (const r of rows) {
    const fields: ChainFields = {
      organizationId,
      chainPosition: Number(r.chain_position),
      previousHash: r.previous_hash,
      occurredAt: r.occurred_at,
      actorUserId: r.actor_user_id,
      actorRole: r.actor_role ?? null,
      premisesId: r.premises_id ?? null,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      reason: r.reason ?? null,
      correlationId: r.correlation_id ?? null,
      beforeHash: r.before_hash ?? null,
      afterHash: r.after_hash ?? null,
    }
    if (fields.chainPosition !== expected || fields.previousHash !== previous || recordHash(fields) !== r.record_hash)
      return { ok: false, brokenAt: fields.chainPosition }
    previous = r.record_hash
    expected++
  }
  return { ok: true, length: rows.length }
}
