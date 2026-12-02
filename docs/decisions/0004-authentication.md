# 0004 — Authentication

Status: **Proposed**, 2 Dec 2026 · open questions answered (see the end); awaiting approval before Phase 1 Step 1.2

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
| Lockout | Our `hooks.before` on sign-in: after 5 failed passwords for an account, lock it for 15 minutes and audit it; per-IP rate limit stays on, stored in the database | Better Auth has none for passwords |
| MFA | TOTP + backup codes at sign-in, **required** for Owner, General Manager, System Administrator and Superintendent / PIC: until they enrol, their session can only reach the enrolment screen (our hook, since the plugin is opt-in) | R1 |
| Sessions | Database sessions; `session.cookieCache` **off**. Back office: ends after **1 hour idle** (`expiresIn` 1 hour, sliding with `updateAge` 5 minutes) and after **12 hours** at most (our hook compares the session's creation time, since Better Auth has no absolute cap). POS: ends at sign-out or shift close, 12 hours at most. | R2: revocation takes effect on the next request; shared office PCs do not stay signed in |
| Suspension | Suspending a user (our `users.status`) calls `revokeUserSessions` and revokes their offline grants | R2 |
| Cookies and CSRF | `HttpOnly`, `Secure`, `SameSite=Strict` session cookie; Origin check on every state-changing request; `trustedOrigins` lists the back office and POS origins only | R8 |
| Audit | `hooks.after` and `databaseHooks` write sign-in, failed sign-in, sign-out, MFA enrol/verify, lockout and revocation events to the audit service, with no passwords, codes or tokens in them | R9 |
| Not used | Social sign-in, magic links, impersonation (the admin plugin's impersonation stays disabled) | Not needed; impersonation conflicts with accountability |

### 2. Terminals: enrolment and device identity (ours)

1. An Owner or General Manager, signed in with MFA, registers a terminal in the back office for a premises and register. The server returns a **one-time enrolment code** (single use, valid 15 minutes).
2. The POS creates a **non-extractable ECDSA P-256 key pair** with WebCrypto, keeps the private key in IndexedDB (it cannot be exported, even by our own code), and sends the public key with the code.
3. The server stores the terminal: id, organization, premises, register, public key, status (`active`, `revoked`), enrolled by and when.
4. Online, the terminal proves itself by signing a server challenge and receives a **short-lived terminal token** (JWT via `jose`, 15 minutes). POS API calls need both the user's session and the terminal token. The premises comes from the terminal record (R6, AC-02).
5. **Revocation:** an Owner or GM marks the terminal revoked; it gets no new tokens, and its current token expires within 15 minutes. Events it already captured still sync and go to review (spec §14.4: assess pending events).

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
