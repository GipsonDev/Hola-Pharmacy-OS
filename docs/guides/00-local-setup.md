# Local setup

One-time setup for running everything, including all tests, on your own machine.

## 1. Install

| Tool | Version | Why |
| --- | --- | --- |
| Git | latest | Source control. On Windows, Git for Windows also installs **Git Bash**, which Claude Code and the repo's hooks need |
| Node.js | 22 LTS | Runs the API, builds the apps, runs tests |
| pnpm | 10 (`npm install -g pnpm@10`) | Package manager for the monorepo |
| Docker Desktop | latest | Runs PostgreSQL 17 for development and database tests |
| Go | 1.24+ | Builds and tests the print agent only |
| VS Code + Claude Code extension | latest | Where you work with Claude Code |

## 2. About XAMPP

XAMPP is not used by this project. It ships Apache, PHP and MySQL/MariaDB; Hola Pharmacy OS needs **PostgreSQL**, which runs in Docker. You can keep XAMPP installed, but:

- **Stop XAMPP's MySQL and Apache while you work** to free memory and avoid confusion. They use ports 3306 and 80/443, which don't clash with this project (5432, 3001, 5173, 5174).
- **Don't install PostgreSQL through XAMPP add-ons or a second local Postgres.** If something else already uses port 5432, either stop it or change the port in `docker-compose.yml` and `.env`.

## 3. First run

```bash
git clone https://github.com/GipsonDev/Hola-Pharmacy-OS.git
cd Hola-Pharmacy-OS
pnpm install
cp .env.example .env          # Windows PowerShell: Copy-Item .env.example .env
docker compose up -d postgres
pnpm db:migrate
pnpm check                    # typecheck + unit tests
```

Database tests (tenant isolation, append-only ledger, idempotency):

```bash
# Git Bash / macOS / Linux
DATABASE_URL=postgres://hola:hola@localhost:5432/hola pnpm --filter @hola/db test:db
# PowerShell
$env:DATABASE_URL="postgres://hola:hola@localhost:5432/hola"; pnpm --filter @hola/db test:db
```

Print agent tests:

```bash
cd apps/print-agent && go test ./...
```

Everything should pass before you start Phase 1. If anything fails, paste the error into Claude Code with: *"Setup check failed on my machine. Here is the output. Diagnose it; don't change application code unless the fix needs it."*

## 4. Run the apps

```bash
pnpm --filter @hola/api dev     # http://localhost:3001/health
pnpm --filter @hola/web dev     # http://localhost:5173
pnpm --filter @hola/pos dev     # http://localhost:5174
```

## 5. Claude Code settings

- Open the repo folder in VS Code and start Claude Code there. It reads `CLAUDE.md` automatically.
- The repo's hooks (`.claude/hooks/*.sh`) run with `bash`. On Windows, make sure Git Bash is installed; Claude Code uses it.
- Keep permission prompts on. Approve file edits, but read every `git push`, `pnpm add` and migration command before approving.
- The Playwright MCP server in `.mcp.json` starts on first use (it needs `npx` and downloads a browser the first time).

## 6. Database roles and sign-in settings

The API never connects as the database owner: superusers and roles with `BYPASSRLS` skip row-level security, which is what keeps organizations apart (AC-01).

| Role | What it is | Created by |
| --- | --- | --- |
| Migration owner (`hola` locally) | Owns the schema and runs `pnpm db:migrate`. Must be superuser or have `BYPASSRLS` (migration 0002 checks), because the login lookup function runs with its rights. | Docker locally; your hosting setup in production |
| `hola_app` | Group role with the API's table privileges. No login. | Migration 0002 |
| `hola_api` (name from `API_DATABASE_URL`) | The login the API uses. Member of `hola_app`, never superuser or `BYPASSRLS`. | `pnpm db:roles` |

After migrating, and whenever the API password changes:

```bash
pnpm db:migrate
pnpm db:roles   # reads DATABASE_URL (owner) and API_DATABASE_URL (API login) from .env
```

Then fill the sign-in settings in `.env` (see `.env.example`): `BETTER_AUTH_SECRET` (at least 32 random characters, never committed), `BETTER_AUTH_URL` and `AUTH_TRUSTED_ORIGINS`. The API refuses to start without `API_DATABASE_URL`, `BETTER_AUTH_SECRET` and `TERMINAL_JWT_KEYS`.

**The first Owner.** Create the organization and its first Owner with one command (reads `.env`; the password is asked for at a hidden prompt):

```bash
pnpm --filter @hola/api create-owner --organization "Hola Pharmacy" --login-code hola --name "<Owner's name>" --staff-number owner01
```

Then open http://localhost:5173 and sign in as `hola.owner01`: you choose your own password, then set up two-step verification. Everyone else is added from the People screens. The command refuses an organization that already has an Owner with a login; if it stops before the login is created, run it again with the same organization, login code and name (only while the organization is untouched since).

Whoever runs the command knows the first password until the Owner changes it. In production:
- The Owner signs in straight away, in person, chooses their own password and scans the two-step code with their own phone.
- Run it on a trusted administration host with `NODE_ENV=production`, `DATABASE_URL` from the secret store and the production `AUDIT_HMAC_KEY` (production also checks the password against known breaches).
- Then run `pnpm --filter @hola/api audit:verify --org <organization id>` and keep the printed chain head outside the database.

**Demo catalogue (development only).** To try the catalogue screens, seed one fictional product with a box → strip → tablet hierarchy (labelled demo, left in Draft; refused when `NODE_ENV=production`; running it again changes nothing):

```bash
pnpm --filter @hola/api seed:demo-catalogue --login-code hola
```

The seed's audit record is written under the Owner's id with correlation `setup:seed-demo-catalogue`, so the history shows it as a setup action, not something the Owner did in the app. A demo product can be reviewed but never approved or sold. Since Step 2.2 the seed also gives it one rule version, submitted for review and labelled "Fictional demo — pharmacist to confirm"; running the seed again on an organization seeded earlier adds it. Since Step 2.3 it also adds the demo product to every premises' assortment and gives its packs fictional organization prices (still never sold). Apply the migrations first (`pnpm db:migrate`; 0020 and 0021).

The login code (2–12 lowercase letters or digits) begins every login of the organization (`<login code>.<staff number>`), so staff numbers only need to be unique within it. It can never change afterwards, so choose it carefully.

**Owner break-glass.** If an attack keeps an Owner locked out, the database owner can clear that Owner's locks (Owner accounts only; logged in `auth.break_glass_log`):

```bash
pnpm db:break-glass --login hola.owner-001 --reason "Owner locked out by repeated attempts, identity confirmed in person"
```

In production, use a long random password for the API role, keep it and `BETTER_AUTH_SECRET` in the host's secret store, and run `pnpm db:roles` from the deployment, not from a laptop.

## 7. Fresh database

To start over with an empty database:

```bash
docker compose down -v && docker compose up -d postgres && pnpm db:migrate
```

### "Migration … was edited after it was applied", but nobody edited it

Before the migrator normalised line endings, a database migrated from a Windows checkout (CRLF) stored a different checksum than a Linux checkout (LF) produces. Migrations are now always checked out with LF (`packages/db/migrations/.gitattributes`) and checksummed as LF. If your local database was created before that change:

1. Re-check out the migrations so your copies follow the new LF rule (this changes no content; it keeps `git status` clean and lets the line-ending test in `pnpm check` pass):

   ```powershell
   Remove-Item packages/db/migrations/*.sql; git checkout -- packages/db/migrations
   ```

2. Reset the local database with the "Fresh database" command above. This deletes all local data.

Never do this to a shared or production database: there, compare the file with the applied version and ask before changing anything.
