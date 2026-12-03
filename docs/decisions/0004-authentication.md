# 0004 — Authentication

Status: **Accepted**, 2 Dec 2026 (PR #11). Amended in Step 1.2 with the approved changes, the unlock paths and the spike's findings (see "Changes in Step 1.2" below).

## Requirements (from the spec)

| # | Requirement | Source |
| --- | --- | --- |
| R1 | Strong password hashing; MFA for privileged accounts | §14.1 |
| R2 | Session expiry and revocation; immediate suspension revokes sessions | §5.2, §14.1 |
| R3 | No shared cashier accounts: every accountable action has a named user | §5.3 |
| R4 | Each terminal has a unique device identity and premises assignment; lost terminals are revoked and replacements re-enrolled | §5.3, §14.4 |
| R5 | Offline credentials are scoped, time-limited and revocable on reconnection; offline mode cannot change roles, prices or permissions | §5.3, §11.3, AC-20 |
| R6 | The organization and premises come from the session or terminal, never from the request | Non-negotiable 4, AC-01, AC-02 |
| R7 | Self-hosted, in the Tanzanian production data centre | ADR 0010 |
| R8 | Rate limits, secure cookies, CSRF protection; never log passwords or secrets | §14.1, §14.3 |
| R9 | Audit sign-in, sign-out, failures, suspensions and revocations | §14.3, AC-27 |

## Options compared

npm data checked on 2 Dec 2026.

| | A. Better Auth | B. Build from Fastify parts | C. SuperTokens |
| --- | --- | --- | --- |
| What it is | Auth library inside our API | `@fastify/cookie` + own session table + `@node-rs/argon2` + `otplib` + `@fastify/rate-limit` | Separate auth service ("core") + `supertokens-node` SDK |
| Maintenance | `better-auth` 1.7.29, released 28 Nov 2026; MIT | All parts released Oct–Nov 2026 | `supertokens-node` 24.1.0, Oct 2026; core Apache 2.0 with an `ee/` exception |
| Runs where | Inside the API process; nothing extra to host | Inside the API process | An extra Java service (JDK bundled) on Postgres, to host and patch in Tanzania |
| Fastify | Official guide: catch-all route `/api/auth/*` | Native | No documented Fastify integration |
| Postgres / SQL-first migrations (ADR 0002) | Drizzle adapter reuses our Drizzle + `postgres` setup; the CLI can output SQL to commit as a migration | Our own SQL | The core manages its own tables |
| Password hashing | scrypt by default; documented swap to Argon2 | Our choice | Built in |
| MFA | TOTP + backup codes plugin; opt-in per user (role enforcement is ours) | Ours, with `otplib` | **Paid add-on** ($0.01/MAU, $100/month minimum) |
| Revocation | Database sessions; admin `revokeUserSessions`; `banUser` revokes all sessions | Ours | Built in |
| Lockout | Per-IP rate limit (sign-in 3 per 10 s); 2FA lockout; **no password lockout** | Ours | Partial |
| Terminal enrolment and offline tokens | Not provided | Not provided | Not provided |
| Security-critical code we write | Least of the three: lockout, MFA enforcement, terminals | Most: everything | Little, but an extra service to run |

Not considered further: **Lucia** and its `oslo` helpers are deprecated on npm. **Keycloak** and **Ory** are separate servers, too much to operate for a solo developer. **Auth.js** (`@auth/core` 0.41) is aimed at OAuth/social sign-in and Next.js, which we don't need.

**None of the options covers terminal enrolment or offline login** (R4, R5). That part is ours whatever we pick, and is specified below.

## Decision (proposed)

**Better Auth** for user sign-in, sessions and MFA, plus our own **terminal enrolment and offline grants**. Better Auth sits behind an `auth` module in `apps/api` so that option B remains a fallback if it proves limiting.

### 1. People: Better Auth configuration

| Setting | Proposal | Why |
| --- | --- | --- |
| Identity tables | Better Auth's `user`, `session`, `account`, `verification`, `twoFactor`, `rateLimit` in a separate `auth` schema, snake_case names via `modelName`/`fields`; SQL from `npx auth generate --output` committed as a new migration | ADR 0002 (SQL-first); sign-in happens before the tenant is known, so these tables are **not** under row-level security |
| Link to tenants | New column `users.auth_user_id` (unique) links the tenant-scoped `users` row to the login identity. One identity belongs to one organization in Release 1. | Keeps `users`, roles and credentials under RLS |
| IDs | `advanced.database.generateId` returns our `uuidv7()` | Same ID scheme as the rest of the system |
| Sign-in | Back office: email + password. Cashiers and staff without email: **staff number** + password via the `username` plugin, with an internal placeholder email that is never mailed. A manager resets their passwords; no SMS. | `users.email` is optional; no SMS provider or staff phone numbers needed |
| Password hashing | **Argon2id** via `@node-rs/argon2` (documented `password.hash/verify` override) | OWASP's first choice; replaces scrypt |
| Password rules | Minimum 10 characters, no composition rules, `haveIBeenPwned` check on set/change (sends only a 5-character hash prefix) | NIST-style; blocks known-breached passwords |
| Lockout | Our `hooks.before` on sign-in: after 5 failed passwords for an account, lock it for 15 minutes and audit it; a locked account gets the same answer as a wrong password; per-IP rate limit stays on, stored in the database. Failed TOTP codes use Better Auth's own two-factor lockout (10 failures, 15 minutes). Unlock paths: see "Unlocking" below | Better Auth has none for passwords |
| MFA | TOTP + backup codes at sign-in, **required** for Owner, General Manager, System Administrator and Superintendent / PIC: until they enrol, their session can only reach the enrolment screen (our hook, since the plugin is opt-in) | R1 |
| Sessions | Database sessions; `session.cookieCache` **off**. Back office: ends after **1 hour idle** (`expiresIn` 1 hour, sliding with `updateAge` 5 minutes) and after **12 hours** at most (our hook compares the session's creation time, since Better Auth has no absolute cap). POS: ends at sign-out or shift close, 12 hours at most. | R2: revocation takes effect on the next request; shared office PCs do not stay signed in |
| Suspension | Our `users.status`. The caller hook checks it on every request; a suspended user's sessions are deleted at once, sign-in is refused, and (Phase 5) their offline grants are revoked. The Better Auth admin plugin is **not** used, so there is no second "role" field next to ours | R2 |
| Cookies and CSRF | `HttpOnly`, `Secure`, `SameSite=Strict` session cookie; Origin check on every state-changing request; `trustedOrigins` lists the back office and POS origins only | R8 |
| Audit | `hooks.after` and `databaseHooks` record sign-in, failed sign-in, sign-out, MFA failures, lockout, unlock and revocation events, with no passwords, codes or tokens in them. Until the hash-chained audit service exists (Step 1.7) they go to the structured log as `auth.*` events | R9 |
| Not used | Social sign-in, magic links, the admin plugin (and with it impersonation) | Not needed; impersonation conflicts with accountability |

### Unlocking (condition d)

| Who is locked | How it is unlocked | Logged as |
| --- | --- | --- |
| Anyone | Automatically after 15 minutes | — |
| An Owner | **MFA recovery** only: `POST /v1/auth-recovery/owner-unlock` with their full login (`<login_code>.<staff number>`, e.g. `hola.owner-001`) or email and a current TOTP code or an unused backup code (used once). It clears the password lockout; it does not sign them in. Every refusal looks the same and takes the same minimum time. Attempts count on a recovery counter of their own (5 failures lock recovery for 1 hour), never on Better Auth's two-factor lock, so attacking recovery cannot stop the Owner signing in normally with password + TOTP. The route is also limited to 5 attempts per minute per address. No user can unlock an Owner. If an attack keeps the Owner locked out, the database owner can run **break-glass**: `pnpm db:break-glass --login <owner login or email> --reason "<why>"` clears the Owner's password, recovery and TOTP locks (it changes neither password nor MFA and signs nobody in). Owner accounts only; suspended users are refused; every use is written to `auth.break_glass_log`, which the API role cannot read or change. | `auth.unlock.mfa_recovery`, failures `auth.unlock.mfa_recovery_failure`; break-glass in `auth.break_glass_log` |
| A Superintendent / PIC | An **Owner** only, with a reason: `POST /v1/identity/users/:userId/unlock`. | `auth.unlock` with actor, target, organization and reason |
| Any other user | An **Owner**, or a **General Manager** for staff whose every premises is one of theirs and who hold no manager and no Superintendent / PIC role (`canUnlockUser` in `packages/rules`), with a reason: `POST /v1/identity/users/:userId/unlock`. Nobody unlocks themselves this way. | `auth.unlock` with actor, target, organization and reason |

### Changes in Step 1.2 (approved 2 Dec 2026, or found by the spike)

- No Better Auth admin plugin: suspension uses `users.status` and deletes sessions (above).
- Auth events go to the structured log until Step 1.7.
- Public sign-up is disabled, and that also blocks Better Auth's server-side sign-up call. Logins are created only by `createStaffLogin()` through Better Auth's internal adapter, for an existing user of the organization.
- Staff numbers need a custom username rule: 3–30 letters, digits and hyphens (the plugin's default rejects hyphens).
- Better Auth's generated schema uses `text` ids and timestamps without time zone; our `auth` tables use `uuid` and `timestamptz` (migration 0002), which the Drizzle adapter accepts.
- With MFA on, the password step creates no session; our hooks record it as `auth.sign_in.mfa_pending`, not as a sign-in, and decide that from the user's MFA flag because the two-factor plugin sets its response after our hook runs.
- `app_login_context()` is the only lookup before a tenant is known: `SECURITY DEFINER`, `search_path = pg_catalog, public, auth`, executable by `hola_app` only. Its owner must bypass row-level security; migration 0002 refuses to run otherwise.
- Pinned versions: `better-auth`, `@better-auth/core`, `@better-auth/drizzle-adapter` 1.7.29; `@better-auth/utils` 0.5.1 (it has no 1.7.29 release).

### Hardening from the security review of Step 1.2

- **Only the Better Auth endpoints we use exist** (sign-in, sign-out, get-session, change-password, two-factor enable / verify / backup codes); everything else, including sign-up, username availability, profile and username changes and MFA disable, answers 404. Usernames (staff numbers) are immutable.
- **"Trust this device" is refused**, so MFA is asked at every sign-in.
- **`/v1/auth/*` applies the same session policy as our routes**: suspended users and sessions past 12 hours are stopped there too.
- **Lockout is race-free**: each attempt is counted before the password is checked, in one statement; a locked account is refused, and the refusal costs the same as checking a wrong password.
- **Rate limits use the real client address.** The API sets the address Better Auth sees from the connection, never from a client header; behind a reverse proxy set `TRUST_PROXY` to the exact number of proxies.
- **Backup codes are spent with a compare-and-swap**, so one code cannot be used twice at the same moment.
- **The API role's grants are table by table**: no UPDATE or DELETE on `inventory_movements` and `audit_events`, no direct writes to `stock_balances` (the movement trigger now runs as its owner, with a fixed `search_path`), and future tables get SELECT and INSERT only unless their migration says otherwise. `organizations` now has row-level security.
- **`pnpm db:roles` refuses** the migration owner, `hola_app` itself, superusers, BYPASSRLS roles, roles that own objects and roles that belong to any group other than `hola_app`, and sends the password (printable ASCII only) as a SCRAM verifier so it never appears in database logs.
- **No endpoint hands out MFA secrets after enrolment**: `/two-factor/get-totp-uri` and `/two-factor/generate-backup-codes` are not exposed; the TOTP URI and backup codes are shown once, at enrolment. Wrong passwords on `/change-password` and `/two-factor/enable` count towards the account lockout, and a locked account gets the same answer as a wrong password there too.
- **The stock views run with the caller's rights** (`security_invoker`), so row-level security applies to them; before, they ran as their owner and showed every organization's balances.
- **The balance trigger refuses cross-tenant movements**: running as its owner, it checks that the location, batch and actor belong to the movement's organization (foreign keys alone only check that the ids exist).
- Known limitation: a failed TOTP code at sign-in (`auth.mfa.failure`) is logged without the user, because Better Auth identifies the pending sign-in only by its cookie.

### Decided 2 Dec 2026

- **Staff numbers are unique per organization.** Each organization has a `login_code` (2–12 lowercase letters or digits); the stored login is `<login_code>.<staff number>`, e.g. `hola.mlg-0042`. Two organizations can use the same staff number; inside one it stays unique, and creating a login can only reveal clashes within your own organization. On an enrolled POS terminal (PR C) the terminal knows its organization, so cashiers type only their staff number. Emails stay unique across all organizations: an email identifies one person. A login cannot be created until the organization has a login code. Setting the code is a database-owner task: the API role may only rename its organization, and a trigger refuses any change to a login code once it is set (every login contains it, and a freed code could be claimed by another organization). Two logins created for the same staff number at the same moment end in one success and one `409`.
- **Break-glass for Owner accounts only**, run by the database owner and logged (see "Unlocking"). An attack can still keep an Owner's password and recovery locked while it continues; break-glass is how the Owner gets back in. Keying the recovery lock on account and client address, and alerting on repeated lockouts, remain possible later improvements.
- **Only an Owner can unlock a Superintendent / PIC** (`canUnlockUser`).

Known limitations, accepted for now (fourth review): if a password check that never ran and a wrong-password attempt are reserved concurrently, releasing the first can lift the lock the second set (at most about one extra guess, and only with an open session); a reservation is left counted if the request fails with an unexpected server error rather than an auth error.

Also from the third review: wrong-password checks on `/change-password` and `/two-factor/enable` count towards the lockout only when the current password was actually checked and wrong (a rejected new password does not count), and the balance trigger also refuses reversals that point at another organization's movement.

### 2. Terminals: enrolment and device identity (ours)

1. An Owner or General Manager, signed in with MFA, registers a terminal in the back office for a premises and register. The server returns a **one-time enrolment code** (single use, valid 15 minutes).
2. The POS creates a **non-extractable ECDSA P-256 key pair** with WebCrypto, keeps the private key in IndexedDB (it cannot be exported, even by our own code), and sends the public key with the code.
3. The server stores the terminal: id, organization, premises, register, public key, status (`active`, `revoked`), enrolled by and when.
4. Online, the terminal proves itself by signing a server challenge and receives a **short-lived terminal token** (JWT via `jose`, 15 minutes). POS API calls need both the user's session and the terminal token. The premises comes from the terminal record (R6, AC-02).
5. **Revocation (condition b):** an Owner, or a GM of that premises, marks the terminal revoked with a reason. The caller hook checks the terminal's status in the database on **every** terminal-authenticated request, so its still-unexpired token is refused at once; it also gets no new challenge or token. Events it already captured still sync and go to review (spec §14.4: assess pending events). Terminals are never deleted.

**As built (Step 1.2 PR C, migration 0003):**

- `POST /v1/terminals` (Owner, or GM of the premises, signed in with MFA) returns a 10-character enrolment code (`XXXXX-XXXXX`, Crockford base32, single use, 15 minutes); only its SHA-256 is stored.
- `POST /v1/terminals/enrol` takes the code and a **public** EC P-256 JWK (a key with private parts is refused); `POST /v1/terminals/challenge` returns a one-time nonce (60 seconds); `POST /v1/terminals/token` checks the device's ECDSA P-256 / SHA-256 signature over `hola-terminal-token:<challengeId>:<nonce>` and returns the token. The challenge is used up even when the signature is wrong. These three routes are rate-limited per address. Every failed enrolment looks the same, and every failed token request looks the same; the challenge route does answer differently for an active terminal than for an unknown or inactive one (terminal ids are random UUIDs, so this reveals little). Spent and expired challenges are deleted when a new one is issued.
- Counter requests send the user's session cookie **and** `Authorization: Bearer <terminal token>`. The terminal must belong to the user's organization, be active, and be at a premises the user may work at (AC-02). `GET /v1/terminals/current` is the first route that requires both.
- **The lifecycle holds in the database (migration 0004)**, for every role: a new terminal starts `pending` with no key, at a premises of its own organization; the only changes are pending → active (by enrolment, with a key), pending → revoked and active → revoked; revoked is final; the key, organization, premises and register never change; a spent enrolment code never works again. The API role may insert only a terminal's basic details, update only the revocation fields, and cannot change enrolment codes at all.
- The two lookups before a tenant is known, `app_redeem_enrolment()` and `app_terminal_auth()`, are `SECURITY DEFINER` with `search_path = pg_catalog, public, auth`, executable by `hola_app` only (condition a).

**Terminal token keys and rotation (condition c).** Tokens are HS256 JWTs (issuer `hola-api`, audience `hola-terminal`, 15 minutes) whose header carries the `kid` of the key that signed them. Keys come only from the environment, never from the repository:

```
TERMINAL_JWT_KEYS=2027-01:<base64url secret>,2026-07:<older secret>
```

Each secret is at least 32 random bytes; kids are unique. The **first** key signs; **every** listed key verifies. To rotate: (1) generate a new key and put it first, keeping the current one second; deploy. (2) After 15 minutes, when no token signed with the old key can still be valid, remove the old key; deploy. To withdraw a leaked key at once, remove it and deploy: every token it signed is refused immediately, and terminals simply fetch a new token with a fresh challenge.

### 3. Offline login: offline grants (ours)

1. While online, after a cashier signs in on an enrolled terminal, the server issues an **offline grant**: a server-signed token naming the user, the terminal, the premises, the allowed offline operations (ordinary sales only, within limits, spec §11.3) and an expiry. It is valid only on that terminal.
2. The cashier sets a **6-digit offline PIN** on that terminal. The terminal stores only a slow hash of it (PBKDF2 via WebCrypto, high iteration count), bound to the grant. Five wrong PINs wipe the grant on that terminal. The PIN stops colleagues using each other's grants at the counter; it does not stop someone who copies the device's storage, which is why the server-side controls in point 5 matter.
3. Offline, the cashier unlocks with the PIN; each event records the user, terminal and grant id.
4. **Expiry:** **72 hours** from issue, renewed whenever the terminal is online, matching the 72-hour offline target (ADR 0013). A grant only lets someone record ordinary sales on that one enrolled terminal, and those sales reach the server only through sync, where events from a revoked terminal or user go to review. A longer grant therefore adds little central risk, and it keeps a branch selling through a multi-day outage.
5. **Revocation (AC-20):** suspending the user or revoking the terminal revokes their grants on the server. At the next reconnect the terminal learns of it and deletes the grant, so no further offline sales by that user are possible. On sync, the server treats events signed with a grant revoked before the event's sequence position as `review_required`, never silently discards them (non-negotiable 11).
6. Offline mode never allows sign-in for a user who has no grant on that terminal, and never changes roles, prices or permissions (AC-20).

## What this rules out

- Shared counter accounts, and cashiers selling without their own sign-in (R3).
- A separate authentication server to run, and paid MFA.
- Reading the organization or premises from request bodies or URLs.
- Session caches that delay revocation.
- Offline sign-in on a terminal that has not been enrolled, or by a user who has never signed in online on it.
- SMS sign-in or SMS password reset in Release 1.

## Consequences

- New dependencies (ask before adding, per CLAUDE.md): `better-auth`, `@better-auth/drizzle-adapter`, `@node-rs/argon2`, `jose`. No `pg` driver is needed.
- A new migration for the `auth` schema, the `users.auth_user_id` column, terminals, enrolment codes, offline grants and lockout counters. Migration 0001 is not edited.
- The API connects as a non-superuser role (Step 1.2); a separate role or grants control access to the `auth` schema.
- Better Auth is pinned to a minor version and upgraded deliberately: 1.8 is in beta, and every upgrade must re-run the auth tests.
- Phase 5 Step 5.4 implements the offline grants from section 3.

## Answers to the open questions (2 Dec 2026)

The decisions above already include these answers.

1. **MFA roles:** Owner, General Manager, System Administrator **and Superintendent / PIC**. The PIC approves rule versions, which decide what every premises may sell, and restricted dispensing, so a taken-over PIC account is a regulatory problem. MFA is asked at sign-in, not at each approval, so the counter is not slowed down.
2. **Session length:** back office **1 hour idle, 12 hours at most**. A 12-hour sliding session would have meant 12 hours idle on a shared office PC. POS sessions end at sign-out or shift close, 12 hours at most.
3. **Offline grant lifetime:** **72 hours**, matching the offline target. The first draft proposed 24 hours; on review, a grant only allows ordinary sales on one enrolled terminal and every event is checked on sync, so the shorter lifetime bought little safety at the cost of stopping sales in a long outage.
4. **Cashier sign-in:** **staff number + password**, with a manager resetting passwords. No SMS provider, no cost per message, and no staff phone numbers stored.
5. **Spike before building:** Step 1.2 starts by confirming in code that the `username` plugin works with a placeholder email, and that the Drizzle adapter works with our `postgres` driver. If either fails, this ADR is updated before the rest of the build.

## Sources

- Spec: `docs/spec/03-roles-access.md` §5, `09-offline-sync.md` §11, `12-security-privacy.md` §14; ADR 0001, 0002, 0010, 0013
- Better Auth docs (read 2 Dec 2026): integrations/fastify, concepts/database, concepts/cli, adapters/drizzle, plugins/2fa, plugins/username, plugins/phone-number, plugins/have-i-been-pwned, plugins/admin, concepts/session-management, concepts/rate-limit, concepts/hooks, reference/options
- SuperTokens docs and pricing (read 2 Dec 2026): deployment/self-host-supertokens, pricing, additional-verification/mfa
- npm registry (2 Dec 2026): `better-auth`, `lucia` (deprecated), `oslo` (deprecated), `@fastify/*`, `@node-rs/argon2`, `otplib`, `jose`, `supertokens-node`, `@auth/core`
