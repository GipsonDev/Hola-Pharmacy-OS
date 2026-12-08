/**
 * Terminal tokens (ADR 0004 §2, condition c): 15-minute JWTs, HS256, signed with a key from
 * TERMINAL_JWT_KEYS and carrying its `kid`, so keys can be rotated:
 *
 *   TERMINAL_JWT_KEYS=2026-12:<base64url secret>,2026-06:<older secret>
 *
 * The FIRST key signs; every listed key verifies. Rotation: put the new key first and keep the
 * old one second; after 15 minutes (the longest a token lives) remove the old one.
 * The status of the terminal is still checked in the database on every request: a valid
 * token from a revoked terminal is refused (condition b).
 */
import { randomUUID } from 'node:crypto'
import { SignJWT, jwtVerify, type JWTHeaderParameters } from 'jose'

export const TERMINAL_TOKEN_MINUTES = 15
const ISSUER = 'hola-api'
const AUDIENCE = 'hola-terminal'
const KID = /^[A-Za-z0-9._-]{1,40}$/

export type TerminalKeys = { signing: { kid: string; secret: Uint8Array }; verify: ReadonlyMap<string, Uint8Array> }
export type TerminalClaims = { terminalId: string; organizationId: string; premisesId: string }

/** Parses "kid:base64url,kid:base64url". Each secret must be at least 32 random bytes. */
export function parseTerminalKeys(value: string): TerminalKeys {
  const entries = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const i = entry.indexOf(':')
      const kid = entry.slice(0, i)
      const secret = Buffer.from(entry.slice(i + 1), 'base64url')
      if (i < 1 || !KID.test(kid)) throw new Error('TERMINAL_JWT_KEYS: each entry is "<kid>:<base64url secret>" with a simple kid')
      if (secret.length < 32) throw new Error(`TERMINAL_JWT_KEYS: key "${kid}" must be at least 32 random bytes`)
      return [kid, new Uint8Array(secret)] as const
    })
  if (entries.length === 0) throw new Error('TERMINAL_JWT_KEYS must contain at least one key')
  const verify = new Map(entries)
  if (verify.size !== entries.length) throw new Error('TERMINAL_JWT_KEYS: duplicate kid')
  const [kid, secret] = entries[0]!
  return { signing: { kid, secret }, verify }
}

export async function issueTerminalToken(keys: TerminalKeys, claims: TerminalClaims, now = new Date()): Promise<{ token: string; expiresAt: Date }> {
  const iat = Math.floor(now.getTime() / 1000)
  const exp = iat + TERMINAL_TOKEN_MINUTES * 60
  const token = await new SignJWT({ org: claims.organizationId, prem: claims.premisesId })
    .setProtectedHeader({ alg: 'HS256', kid: keys.signing.kid, typ: 'JWT' })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(claims.terminalId)
    .setJti(randomUUID())
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(keys.signing.secret)
  return { token, expiresAt: new Date(exp * 1000) }
}

/** Returns the claims, or null for any invalid, expired or unknown-key token. */
export async function verifyTerminalToken(keys: TerminalKeys, token: string): Promise<TerminalClaims | null> {
  try {
    const { payload } = await jwtVerify(
      token,
      (header: JWTHeaderParameters) => {
        const key = header.kid ? keys.verify.get(header.kid) : undefined
        if (!key) throw new Error('unknown kid')
        return key
      },
      { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE, requiredClaims: ['exp', 'sub', 'iat'] },
    )
    if (typeof payload.sub !== 'string' || typeof payload.org !== 'string' || typeof payload.prem !== 'string') return null
    return { terminalId: payload.sub, organizationId: payload.org, premisesId: payload.prem }
  } catch {
    return null
  }
}
