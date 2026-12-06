/**
 * Audit service with a per-organization hash chain (spec §14.3, AC-27). Appending came with Step 1.4;
 * Step 1.7 (decided 6 Dec 2026, a/a/a/a) keys the chain, records the terminal and request, and adds
 * reading, verification, checkpoints and export.
 *
 * Each record stores the previous record's hash and a hash over its own canonical content, so any edit,
 * removal or reordering breaks the chain. Since Step 1.7 that hash is an HMAC under a server key the
 * database does not hold (keys.ts): someone who can write to the database but lacks the key cannot
 * rewrite the chain and recompute it. Before/after states are stored as keyed hashes only, so a state
 * with few possible values cannot be confirmed by guessing. Records written before Step 1.7 keep plain
 * SHA-256 (hash_key_id 'sha256'). Those need no secret, so the verifier treats any plain record as a
 * break (a downgrade) unless legacy records are allowed, which only a development database may do (keys.ts).
 *
 * Records are appended in the SAME transaction as the change they describe, under a per-organization
 * lock, so the chain has one order. Checkpoints record the head at a moment: a later chain that is
 * shorter, or differs there, is reported (the verify command also prints the head to keep elsewhere).
 *
 * The client is shared with Drizzle (pass-through converters): timestamps go in and come back as
 * ISO-8601 UTC text, so the hash input is exactly what is stored.
 */
import { createHash } from 'node:crypto'
import type { TransactionSql } from '@hola/db'
import type { AppRole } from '@hola/domain'
import type { AuditScope } from '@hola/rules'
import type { Caller } from '../identity/caller.ts'
import { auditKeys, hmac, type AuditKey, type AuditKeys } from './keys.ts'

export type AuditEntry = {
  actorUserId: string
  actorRole: AppRole | null
  premisesId?: string | null
  /** The enrolled terminal the request came from, if any. */
  terminalId?: string | null
  action: string
  entityType: string
  entityId: string
  reason?: string | null
  /** The request id, so the records of one request can be found together. */
  correlationId?: string | null
  before?: unknown
  after?: unknown
}

const SENIORITY: ReadonlyArray<AppRole> = ['Owner', 'General Manager']
/** Credentials and their evidence are professional acts: the PIC role ranks before the GM's there. */
export const PROFESSIONAL_SENIORITY: ReadonlyArray<AppRole> = ['Owner', 'Superintendent / PIC', 'General Manager']

/** The role a change is recorded under: the first of `order` the caller holds, else their first role. */
export function actingRole(c: Caller, order: ReadonlyArray<AppRole> = SENIORITY): AppRole | null {
  for (const r of order) if (c.roles.includes(r)) return r
  return c.roles[0] ?? null
}

/** Who made a change, from where, in which request: spread into every entry written for a caller. */
export function actorOf(c: Caller, order?: ReadonlyArray<AppRole>): Pick<AuditEntry, 'actorUserId' | 'actorRole' | 'terminalId' | 'correlationId'> {
  return { actorUserId: c.userId, actorRole: actingRole(c, order), terminalId: c.terminal?.id ?? null, correlationId: c.requestId ?? null }
}

const ISO = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
const GENESIS = '0'.repeat(64)
/** hash_key_id of records written before the chain was keyed (migration 0017). */
export const PLAIN_SHA256 = 'sha256'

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

/** The fields a plain-SHA-256 record (before Step 1.7) was hashed over. */
type PlainFields = {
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
/** Keyed records also cover the terminal and the key's id. */
type KeyedFields = PlainFields & { terminalId: string | null; hashKeyId: string }

const plainHash = (f: PlainFields) => sha256(canonicalJson(f))
const keyedHash = (key: AuditKey, f: KeyedFields) => hmac(key, canonicalJson(f))
const stateHash = (key: AuditKey, state: unknown) => (state === undefined ? null : hmac(key, canonicalJson(state)))

/** Appends one record to the organization's chain, inside the caller's transaction. */
export async function appendAudit(tx: TransactionSql, organizationId: string, entry: AuditEntry): Promise<{ chainPosition: number; recordHash: string }> {
  const key = auditKeys().current
  await tx`select pg_advisory_xact_lock(hashtextextended(${'audit:' + organizationId}::text, 0::bigint))`
  const [last] = await tx`
    select chain_position, record_hash from audit_events
    where organization_id = ${organizationId} order by chain_position desc limit 1`
  // clock_timestamp(), read after the lock: now() is the transaction's start, which could put a later
  // chain position before an earlier one in time when two changes wait on the lock.
  const [{ now }] = (await tx`select to_char(clock_timestamp() at time zone 'UTC', ${ISO}) as now`) as unknown as [{ now: string }]
  const fields: KeyedFields = {
    organizationId,
    chainPosition: last ? Number(last.chain_position) + 1 : 1,
    previousHash: (last?.record_hash as string | undefined) ?? GENESIS,
    occurredAt: now,
    actorUserId: entry.actorUserId,
    actorRole: entry.actorRole,
    premisesId: entry.premisesId ?? null,
    terminalId: entry.terminalId ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    reason: entry.reason ?? null,
    correlationId: entry.correlationId ?? null,
    beforeHash: stateHash(key, entry.before),
    afterHash: stateHash(key, entry.after),
    hashKeyId: key.id,
  }
  const hash = keyedHash(key, fields)
  await tx`
    insert into audit_events (organization_id, chain_position, previous_hash, record_hash, hash_key_id, occurred_at, actor_user_id,
      actor_role, premises_id, terminal_id, action, entity_type, entity_id, reason, correlation_id, before_hash, after_hash)
    values (${organizationId}, ${fields.chainPosition}, ${fields.previousHash}, ${hash}, ${key.id}, ${fields.occurredAt}::timestamptz,
      ${fields.actorUserId}, ${fields.actorRole}::app_role, ${fields.premisesId}, ${fields.terminalId}, ${fields.action},
      ${fields.entityType}, ${fields.entityId}, ${fields.reason}, ${fields.correlationId}, ${fields.beforeHash}, ${fields.afterHash})`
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

// ---------------------------------------------------------------- verification
export type BreakReason =
  /** A position is missing or out of order (a record was removed). */
  | 'gap'
  /** previous_hash does not name the record before it. */
  | 'link'
  /** The record's content does not match its hash (it was edited, or forged without the key). */
  | 'hash'
  /** A plain-SHA-256 record: after a keyed one, or anywhere unless legacy records are allowed (development). */
  | 'downgrade'
  /** Signed with a key this server does not have. */
  | 'unknown_key'
  /** The record at a checkpoint has a different hash. */
  | 'checkpoint_mismatch'
  /** The chain is shorter than a checkpoint: records at the end were removed. */
  | 'truncated'

export type ChainHead = { position: number; hash: string } | null
export type ChainReport =
  | { ok: true; length: number; head: ChainHead; keyedFrom: number | null; checkpoints: number }
  | { ok: false; brokenAt: number; reason: BreakReason; length: number }

const BATCH = 2000

/**
 * Walks the organization's chain from the start, recomputing every hash, then checks it against the
 * recorded checkpoints. Reports the first break. Inside a transaction that can read the organization's
 * rows (the API's withTenant, or the migration owner for the verify command).
 */
export async function verifyAuditChain(tx: TransactionSql, organizationId: string, keys: AuditKeys = auditKeys()): Promise<ChainReport> {
  const checkpoints = (await tx`
    select chain_position, record_hash from audit_checkpoints where organization_id = ${organizationId} order by chain_position`).map((c) => ({
    position: Number(c.chain_position),
    hash: c.record_hash as string,
  }))
  const watched = new Map(checkpoints.map((c) => [c.position, c.hash]))
  const seen = new Map<number, string>()

  let previous = GENESIS
  let expected = 1
  let keyedFrom: number | null = null
  let after = 0
  const fail = (brokenAt: number, reason: BreakReason): ChainReport => ({ ok: false, brokenAt, reason, length: expected - 1 })

  for (;;) {
    const rows = await tx`
      select chain_position, previous_hash, record_hash, hash_key_id, to_char(occurred_at at time zone 'UTC', ${ISO}) as occurred_at,
        actor_user_id, actor_role::text as actor_role, premises_id, terminal_id, action, entity_type, entity_id, reason, correlation_id,
        before_hash, after_hash
      from audit_events where organization_id = ${organizationId} and chain_position > ${after}
      order by chain_position limit ${BATCH}`
    for (const r of rows) {
      const position = Number(r.chain_position)
      if (position !== expected) return fail(expected, 'gap')
      if (r.previous_hash !== previous) return fail(position, 'link')
      const plain: PlainFields = {
        organizationId,
        chainPosition: position,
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
      let computed: string
      if (r.hash_key_id === PLAIN_SHA256) {
        // A plain record needs no secret: a whole chain of them could be rewritten. Only a development
        // database with records from before 0017 may allow them, and never after a keyed one.
        if (keyedFrom !== null || !keys.allowPlainSha256) return fail(position, 'downgrade')
        computed = plainHash(plain)
      } else {
        const key = keys.all.get(r.hash_key_id as string)
        if (!key) return fail(position, 'unknown_key')
        keyedFrom ??= position
        computed = keyedHash(key, { ...plain, terminalId: r.terminal_id ?? null, hashKeyId: key.id })
      }
      if (computed !== r.record_hash) return fail(position, 'hash')
      if (watched.has(position)) seen.set(position, r.record_hash)
      previous = r.record_hash
      expected++
    }
    if (rows.length < BATCH) break
    after = expected - 1
  }

  const length = expected - 1
  for (const c of checkpoints) {
    if (c.position > length) return { ok: false, brokenAt: length + 1, reason: 'truncated', length }
    if (c.position > 0 && seen.get(c.position) !== c.hash) return { ok: false, brokenAt: c.position, reason: 'checkpoint_mismatch', length }
  }
  return { ok: true, length, head: length ? { position: length, hash: previous } : null, keyedFrom, checkpoints: checkpoints.length }
}

/**
 * Records the chain head as a checkpoint, after verifying the chain (a broken chain is not checkpointed).
 * `recordedBy` is null for the verify command.
 */
export async function recordCheckpoint(
  tx: TransactionSql,
  organizationId: string,
  recordedBy: string | null,
): Promise<{ report: ChainReport; checkpoint: ChainHead }> {
  // The audit lock: no record can be appended between verifying and recording the head.
  await tx`select pg_advisory_xact_lock(hashtextextended(${'audit:' + organizationId}::text, 0::bigint))`
  const report = await verifyAuditChain(tx, organizationId)
  if (!report.ok) return { report, checkpoint: null }
  const head = report.head ?? { position: 0, hash: GENESIS }
  await tx`insert into audit_checkpoints (organization_id, chain_position, record_hash, recorded_by)
    values (${organizationId}, ${head.position}, ${head.hash}, ${recordedBy})`
  return { report: { ...report, checkpoints: report.checkpoints + 1 }, checkpoint: head }
}

// ---------------------------------------------------------------- reading
export type AuditFilters = {
  actorUserId?: string | undefined
  premisesId?: string | undefined
  action?: string | undefined
  entityType?: string | undefined
  entityId?: string | undefined
  /** Business days in Dar es Salaam, inclusive (YYYY-MM-DD). */
  from?: string | undefined
  to?: string | undefined
}

export type AuditEventView = {
  chainPosition: number
  occurredAt: string
  actorUserId: string | null
  actorRole: AppRole | null
  premisesId: string | null
  terminalId: string | null
  action: string
  entityType: string
  entityId: string
  reason: string | null
  correlationId: string | null
  recordHash: string
  /** Whether the record is covered by the keyed chain (false: written before Step 1.7). */
  keyed: boolean
}

/**
 * Events the scope allows, newest first: `before` (a chain position) pages backwards. A General
 * Manager's scope only ever returns events recorded at their premises.
 */
export async function listAuditEvents(
  tx: TransactionSql,
  organizationId: string,
  scope: NonNullable<AuditScope>,
  filters: AuditFilters,
  page: { before?: number | undefined; limit: number },
): Promise<AuditEventView[]> {
  const f = filters
  const rows = await tx`
    select chain_position, to_char(occurred_at at time zone 'UTC', ${ISO}) as occurred_at, actor_user_id, actor_role::text as actor_role,
      premises_id, terminal_id, action, entity_type, entity_id, reason, correlation_id, record_hash, hash_key_id
    from audit_events
    where organization_id = ${organizationId}
      ${scope.kind === 'premises' ? tx`and premises_id = any(${scope.premisesIds}::uuid[])` : tx``}
      ${f.actorUserId ? tx`and actor_user_id = ${f.actorUserId}` : tx``}
      ${f.premisesId ? tx`and premises_id = ${f.premisesId}` : tx``}
      ${f.action ? tx`and action = ${f.action}` : tx``}
      ${f.entityType ? tx`and entity_type = ${f.entityType}` : tx``}
      ${f.entityId ? tx`and entity_id = ${f.entityId}` : tx``}
      ${f.from ? tx`and occurred_at >= (${f.from}::date)::timestamp at time zone 'Africa/Dar_es_Salaam'` : tx``}
      ${f.to ? tx`and occurred_at < (${f.to}::date + 1)::timestamp at time zone 'Africa/Dar_es_Salaam'` : tx``}
      ${page.before !== undefined ? tx`and chain_position < ${page.before}` : tx``}
    order by chain_position desc
    limit ${page.limit}`
  return rows.map((r) => ({
    chainPosition: Number(r.chain_position),
    occurredAt: r.occurred_at as string,
    actorUserId: (r.actor_user_id as string | null) ?? null,
    actorRole: (r.actor_role as AppRole | null) ?? null,
    premisesId: (r.premises_id as string | null) ?? null,
    terminalId: (r.terminal_id as string | null) ?? null,
    action: r.action as string,
    entityType: r.entity_type as string,
    entityId: r.entity_id as string,
    reason: (r.reason as string | null) ?? null,
    correlationId: (r.correlation_id as string | null) ?? null,
    recordHash: r.record_hash as string,
    keyed: r.hash_key_id !== PLAIN_SHA256,
  }))
}
