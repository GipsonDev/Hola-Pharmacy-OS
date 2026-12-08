import { createHash, randomBytes, randomInt, webcrypto } from 'node:crypto'
import { canManageTerminals, rolesAtPremises } from '@hola/rules'
import type { Caller } from '../identity/caller.ts'
import type { AuthAudit } from '../identity/audit.ts'
import type { TerminalsRepository } from './repository.ts'
import { issueTerminalToken, verifyTerminalToken, type TerminalKeys } from './tokens.ts'

export class TerminalError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export const ENROLMENT_CODE_MINUTES = 15
export const CHALLENGE_SECONDS = 60
/** Crockford base32 without I, L, O, U: easy to read aloud and type at a counter. */
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

type Deps = { repo: TerminalsRepository; audit: AuthAudit; keys: TerminalKeys }

/** 10 characters (50 bits) shown as XXXXX-XXXXX. Single use and valid 15 minutes, so guessing is hopeless. */
function newEnrolmentCode(): string {
  let code = ''
  for (let i = 0; i < 10; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return `${code.slice(0, 5)}-${code.slice(5)}`
}
export const normaliseCode = (code: string) => code.toUpperCase().replace(/[\s-]/g, '')
const hashCode = (code: string) => createHash('sha256').update(normaliseCode(code)).digest('hex')

/** Owner/GM registers a terminal for a premises and gets its one-time enrolment code (shown once). */
export async function registerTerminal(deps: Deps, caller: Caller, input: { premisesId: string; registerCode: string; label: string }) {
  if (!(await deps.repo.premisesExists(caller.organizationId, input.premisesId))) throw new TerminalError(404, 'premises_not_found', 'Premises not found')
  if (!canManageTerminals(caller.access, input.premisesId)) throw new TerminalError(403, 'not_permitted', 'Only an Owner or a General Manager of this premises can register terminals')
  const code = newEnrolmentCode()
  const expiresAt = new Date(Date.now() + ENROLMENT_CODE_MINUTES * 60_000)
  const terminal = await deps.repo.createWithCode({
    organizationId: caller.organizationId,
    premisesId: input.premisesId,
    registerCode: input.registerCode,
    label: input.label,
    createdBy: caller.userId,
    codeHash: hashCode(code),
    expiresAt,
  })
  deps.audit.record({ action: 'terminal.registered', organizationId: caller.organizationId, actorUserId: caller.userId, detail: { terminalId: terminal.id, premisesId: input.premisesId } })
  return { terminalId: terminal.id, enrolmentCode: code, expiresAt }
}

/** A public EC P-256 key and nothing else (a JWK carrying "d" would be a private key). */
export function publicP256Jwk(value: unknown): JsonWebKey | null {
  const k = value as Record<string, unknown> | null
  if (!k || typeof k !== 'object' || 'd' in k) return null
  if (k.kty !== 'EC' || k.crv !== 'P-256' || typeof k.x !== 'string' || typeof k.y !== 'string') return null
  if (!/^[A-Za-z0-9_-]{43}$/.test(k.x) || !/^[A-Za-z0-9_-]{43}$/.test(k.y)) return null
  return { kty: 'EC', crv: 'P-256', x: k.x, y: k.y }
}

/** The device sends the code and its public key; the terminal becomes active. Every failure looks the same. */
export async function enrolTerminal(deps: Deps, input: { code: string; publicKey: unknown }) {
  const failed = new TerminalError(400, 'enrolment_failed', 'Enrolment code not valid')
  const jwk = publicP256Jwk(input.publicKey)
  if (!jwk) throw new TerminalError(400, 'invalid_public_key', 'Expected a public EC P-256 key (JWK)')
  try {
    await webcrypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  } catch {
    throw new TerminalError(400, 'invalid_public_key', 'Expected a public EC P-256 key (JWK)')
  }
  const redeemed = await deps.repo.redeemEnrolment(hashCode(input.code), jwk)
  if (!redeemed) throw failed
  deps.audit.record({ action: 'terminal.enrolled', organizationId: redeemed.organizationId, detail: { terminalId: redeemed.terminalId } })
  return { terminalId: redeemed.terminalId, premisesId: redeemed.premisesId }
}

const challengeMessage = (challengeId: string, nonce: string) => new TextEncoder().encode(`hola-terminal-token:${challengeId}:${nonce}`)

export async function issueChallenge(deps: Deps, terminalId: string) {
  const info = await deps.repo.authInfo(terminalId)
  if (!info || info.status !== 'active') throw new TerminalError(401, 'terminal_not_active', 'Terminal not enrolled or revoked')
  const nonce = randomBytes(32).toString('base64url')
  const challengeId = await deps.repo.createChallenge(terminalId, nonce, CHALLENGE_SECONDS)
  return { challengeId, nonce, message: `hola-terminal-token:${challengeId}:${nonce}` }
}

/** Verifies the device's ECDSA P-256 / SHA-256 signature (IEEE P1363, as WebCrypto produces) over the challenge. */
export async function issueToken(deps: Deps, input: { terminalId: string; challengeId: string; signature: string }) {
  const refused = new TerminalError(401, 'terminal_auth_failed', 'Terminal could not be verified')
  const nonce = await deps.repo.consumeChallenge(input.challengeId, input.terminalId) // one use, even if verification fails
  if (!nonce) throw refused
  const info = await deps.repo.authInfo(input.terminalId)
  if (!info || info.status !== 'active' || !info.publicKey) throw refused
  const key = await webcrypto.subtle.importKey('jwk', info.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  const signature = Buffer.from(input.signature, 'base64url')
  const ok = signature.length === 64 && (await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, challengeMessage(input.challengeId, nonce)))
  if (!ok) throw refused
  return issueTerminalToken(deps.keys, { terminalId: input.terminalId, organizationId: info.organizationId, premisesId: info.premisesId })
}

export async function revokeTerminal(deps: Deps, caller: Caller, terminalId: string, reason: string) {
  const terminal = await deps.repo.get(caller.organizationId, terminalId) // RLS: other organizations are invisible
  if (!terminal) throw new TerminalError(404, 'terminal_not_found', 'Terminal not found')
  if (!canManageTerminals(caller.access, terminal.premisesId)) throw new TerminalError(403, 'not_permitted', 'Only an Owner or a General Manager of this premises can revoke terminals')
  const revoked = await deps.repo.revoke(caller.organizationId, terminalId, caller.userId, reason)
  await deps.repo.deleteChallenges(terminalId)
  deps.audit.record({ action: 'terminal.revoked', organizationId: caller.organizationId, actorUserId: caller.userId, reason, detail: { terminalId, wasActive: !!revoked } })
  return { revoked: true, alreadyRevoked: !revoked }
}

export type ResolvedTerminal = { id: string; premisesId: string; registerCode: string; label: string }

/**
 * For the caller hook: a bearer terminal token is accepted only if it verifies, belongs to the
 * caller's organization, the terminal is ACTIVE in the database right now (condition b: a
 * revoked terminal's unexpired token is refused at once), and the signed-in user may work at
 * the terminal's premises (AC-02).
 */
export function makeTerminalResolver(deps: Deps) {
  return async (token: string, caller: Caller): Promise<{ terminal: ResolvedTerminal } | { status: number; code: string; message: string }> => {
    const claims = await verifyTerminalToken(deps.keys, token)
    if (!claims || claims.organizationId !== caller.organizationId) return { status: 401, code: 'terminal_auth_failed', message: 'Terminal could not be verified' }
    const t = await deps.repo.get(caller.organizationId, claims.terminalId)
    if (!t || t.status !== 'active') return { status: 401, code: 'terminal_revoked', message: 'This terminal is not active' }
    if (t.premisesId !== claims.premisesId) return { status: 401, code: 'terminal_auth_failed', message: 'Terminal could not be verified' }
    if (rolesAtPremises(caller.access, t.premisesId).length === 0)
      return { status: 403, code: 'premises_not_permitted', message: 'You are not assigned to this terminal\'s premises' }
    return { terminal: { id: t.id, premisesId: t.premisesId, registerCode: t.registerCode, label: t.label } }
  }
}

export type TerminalResolver = ReturnType<typeof makeTerminalResolver>
