# Solo workflow with Claude Code

## The loop for every step

1. **Branch.** `git checkout main && git pull && git checkout -b <type>/<short-name>` (types: `feat`, `fix`, `docs`, `chore`).
2. **Plan.** Paste the step's prompt from the phase guide. Claude reads the spec and proposes a plan. **Read it.** Correct anything wrong before saying "go".
3. **Tests first.** Claude writes failing tests named after the acceptance criteria (AC-xx). Check they fail for the right reason.
4. **Build.** Claude implements in small commits until tests pass. The hooks typecheck after every edit.
5. **Review by agent.** Ask for the reviewer subagent(s) the step names. Fix what they find.
6. **Your review.** Use the checklist below. Run the app and try the feature yourself.
7. **PR and merge.** Push, open a PR, let CI pass, merge, tick the item in `docs/backlog.md`.
8. **`/clear`** before the next step.

## Standard prompts

Copy these when a step doesn't give you something more specific.

**Start of a step**
```text
We're starting <phase guide step name> from docs/guides/<file>.md.
Read CLAUDE.md, docs/spec/README.md and the spec files the step lists.
Plan first: list the files you will create or change, any migration, the tests
(with AC ids) and anything you're unsure about. Wait for my approval before writing code.
```

**After approving the plan**
```text
Approved. Write the failing tests first and run them to show they fail for the
right reason. Then implement in small commits until `pnpm check` passes.
Stop and ask if you hit a decision the spec doesn't answer.
```

**Ask for review**
```text
Run the ledger-security-reviewer subagent on this branch (git diff main...HEAD).
Fix every finding marked severe or high, list anything you chose not to fix and why.
```
(Use `compliance-reviewer` for medicine rules, dispensing, premises activation, credentials, recalls, receipts.)

**Explain before I review**
```text
Summarise this branch for my review: what changed, why, which ACs it covers,
what I should test by hand, and anything risky or left undone. Keep it under 30 lines.
```

**Open the PR**
```text
Update docs/backlog.md (tick the item), make sure `pnpm check` and the DB tests pass,
then push the branch and open a pull request with the summary above.
```

**When Claude goes wrong**
```text
Stop. Revert to the last commit that passed `pnpm check`. Explain what went wrong
in two sentences, then propose a smaller next step.
```

**CI failed**
```text
CI failed on this PR. Here is the log: <paste>. Find the cause and fix it.
Don't weaken or skip tests to make it pass.
```

## Your review checklist

Before merging any PR, check:

- [ ] I understand every changed file, or I asked Claude to explain it.
- [ ] Tests name their AC ids and cover the refusal paths, not just the happy path.
- [ ] No test was deleted, skipped or weakened to make CI pass.
- [ ] Any migration is a **new** file; no committed migration was edited. `schema.ts` matches it.
- [ ] No `UPDATE`/`DELETE` on `inventory_movements` or `audit_events`, and no query outside `withTenant()`.
- [ ] Money is whole TZS integers; no floats or `toFixed` on amounts.
- [ ] Permission checks are in the API, not only in the UI.
- [ ] New user-facing text exists in English and Kiswahili.
- [ ] No secrets, real patient data or real medicine classifications without pharmacist sign-off.
- [ ] I ran the feature myself in the browser.
- [ ] The relevant reviewer subagent ran and its findings are resolved.

## Habits that keep a solo build safe

- **One step per PR.** Big PRs are where mistakes hide when you are the only reviewer.
- **Read plans more carefully than code.** A wrong plan produces lots of plausible code.
- **Never let Claude "fix" a test by changing the expected value** unless you agree the spec was wrong.
- **Keep a decisions log.** When you decide something the spec doesn't cover, ask Claude to add an ADR in `docs/decisions/`.
- **Weekly:** run the full DB tests, `stock_balance_drift` check and `pnpm check` on `main`, and update the backlog dates.
