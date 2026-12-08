/**
 * Test helpers: cookie jar, requests, sign-in with TOTP, and a POS device (WebCrypto P-256)
 * that enrols and fetches terminal tokens exactly as the PWA will.
 */
import { createHmac, webcrypto } from 'node:crypto'
import { expect } from 'vitest'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'

export const PW = 'correct horse battery staple'
export type Jar = Map<string, string>

function absorb(jar: Jar, res: LightMyRequestResponse) {
  const raw = res.headers['set-cookie']
  for (const c of Array.isArray(raw) ? raw : raw ? [String(raw)] : []) {
    const [nv, ...attrs] = c.split(';')
    const i = nv!.indexOf('=')
    const name = nv!.slice(0, i).trim()
    const value = nv!.slice(i + 1)
    if (!value || attrs.some((a) => /max-age=0/i.test(a))) jar.delete(name)
    else jar.set(name, value)
  }
}

export function client(app: () => FastifyInstance, origin: string) {
  const call = async (method: 'GET' | 'POST' | 'PATCH', path: string, opts: { jar?: Jar; body?: object; token?: string; on?: FastifyInstance } = {}) => {
    const res = await (opts.on ?? app()).inject({
      method,
      url: path,
      remoteAddress: `10.30.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
      headers: {
        origin,
        ...(opts.jar?.size ? { cookie: [...opts.jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
      ...(opts.body ? { payload: opts.body } : {}),
    })
    if (opts.jar) absorb(opts.jar, res)
    return res
  }

  const secrets = new Map<string, string>()
  /** Signs in; MFA roles enrol TOTP the first time, then sign in with password + TOTP. */
  async function session(login: string, mfa: boolean): Promise<Jar> {
    const jar: Jar = new Map()
    await call('POST', '/v1/auth/sign-in/username', { jar, body: { username: login, password: PW } })
    if (!mfa) return jar
    const known = secrets.get(login)
    if (known) {
      expect((await call('POST', '/v1/auth/two-factor/verify-totp', { jar, body: { code: totp(known) } })).statusCode).toBe(200)
      return jar
    }
    const enable = await call('POST', '/v1/auth/two-factor/enable', { jar, body: { password: PW } })
    const secret = new URL((enable.json() as { totpURI: string }).totpURI).searchParams.get('secret')!
    await call('POST', '/v1/auth/two-factor/verify-totp', { jar, body: { code: totp(secret) } })
    secrets.set(login, secret)
    return jar
  }

  /** Registers and enrols a terminal at a premises, and returns a fresh terminal token. */
  async function enrolledTerminal(managerJar: Jar, premisesId: string) {
    const reg = await call('POST', '/v1/terminals', { jar: managerJar, body: { premisesId, registerCode: 'R1', label: 'Counter' } })
    expect(reg.statusCode).toBe(201)
    const { terminalId, enrolmentCode } = reg.json() as { terminalId: string; enrolmentCode: string }
    const pair = (await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair
    const publicKey = await webcrypto.subtle.exportKey('jwk', pair.publicKey)
    expect((await call('POST', '/v1/terminals/enrol', { body: { code: enrolmentCode, publicKey } })).statusCode).toBe(200)
    const ch = (await call('POST', '/v1/terminals/challenge', { body: { terminalId } })).json() as { challengeId: string; message: string }
    const signature = Buffer.from(
      await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(ch.message)),
    ).toString('base64url')
    const tok = await call('POST', '/v1/terminals/token', { body: { terminalId, challengeId: ch.challengeId, signature } })
    expect(tok.statusCode).toBe(200)
    return { terminalId, token: (tok.json() as { token: string }).token }
  }

  return { call, session, enrolledTerminal }
}

export function totp(base32: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const ch of base32.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0')
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)))
  const h = createHmac('sha1', key).update(counter).digest()
  const o = h[h.length - 1]! & 0xf
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}
