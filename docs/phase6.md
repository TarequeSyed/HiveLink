# Phase 6: Branch-aware integration

> **Update (0.1.1):** the CLI is published on npm, and the generated workflow now installs it with `npm install -g hivelink --ignore-scripts`. Current tested status: `docs/STATUS.md`.

Decisions: `docs/adr/0008-integration.md`.

## What it does
- **Branch tracking:**
  - `hivelink branch report --task TASK-n`, or the agent tool `report_validation_result`, tells the room the checkout's branch, its exact commit, the task, the component, and whether the commit is pushed.
  - Agents can attach the result of tests, build, lint or a typecheck they actually ran.
  - Validations are tied to a commit: a new commit clears them.
- **Integration runs:** `hivelink integrate --base main --task TASK-1 feat/web` runs on the developer's own laptop:
  1. **Resolve** every selected commit in this clone. Nothing is fetched or pushed implicitly. A missing branch, or a teammate's commit that was never pushed, is reported as "not available", with the exact `git push` and `git fetch` to run.
  2. **Disposable worktree:** a detached worktree at the base commit, under the ignored `.hivelink/integrations/<runId>`.
  3. **Typecheck** the base and each branch alone, using the TypeScript compiler, which executes nothing.
  4. **Merge** the branches one by one inside the worktree. A textual conflict is reported with its files and stops the run. No type or contract result is claimed for a conflicted merge.
  5. **Typecheck the merged result.**
     - Errors that none of the branches has alone are an *interface mismatch*: they merge cleanly but don't fit together.
     - Errors a branch already has alone are blamed on that branch.
     - Errors already on the base are ignored.
  6. **Contract check** of the merged code against the approved contracts (Phase 5).
  7. **Optional build and test commands**, only with `--run "<cmd>"` plus `--allow-run`, which is the consent.
     - Each command has a time limit (`--timeout`, default 600 s) and runs in a minimal environment: PATH and system variables only, a temporary HOME and TEMP, and none of your tokens or secrets.
     - These commands run with your user's permissions. That is not a sandbox, so run only code you trust.
  8. **Cleanup:** the worktree and its Git metadata are removed. A failed cleanup is reported with the path.
  9. **Verify:** HEAD, local branches and tags, and `git status` are compared before and after. The result is recorded, and any change is flagged.
- **Results:**
  - The exact base, branch and merged SHAs, each step's status and time, and the findings are shared with the room.
  - The full logs stay in `.hivelink/integrations/<runId>.json`; they are redacted and capped.
  - Exit codes: 0 means the branches fit together, 1 means a conflict or failure, 2 means the run could not complete (for example, commits not available).
- **Dashboard Integration tab:** reported branches (task, commit, pushed, validations) and integration runs ("Fits together", "Textual conflict", "Merges, but breaks", "Could not run"), with each finding's kind, the exact commits, the steps, and whether the runner's tree was unchanged.
- **MCP:** `get_integration_status` (branches and latest runs) and `report_validation_result`. There is no tool that runs repository code; a person runs `hivelink integrate`. The agent rules say to never merge or push on their own.
- **CI (optional):** `hivelink ci init` writes `.github/workflows/hivelink.yml`.
  - Permissions: `contents: read` only. It uses no secrets.
  - It installs with `npm ci --ignore-scripts`, runs `tsc --noEmit` and `hivelink check --offline --strict`.
  - It never pushes, never merges, and changes no branch protection settings. Making it a required check is the owner's choice.
  - Until the CLI is published (Phase 7), the workflow needs the CLI installed from a tarball or checkout; this is noted in the file.

## Gate evidence (2026-12-13)
| Requirement | Test |
|---|---|
| A known clean combination passes | `tests/integrate.test.ts` "a clean combination passes..." (every step listed and passing) |
| A textually mergeable but incompatible combination fails | "textually mergeable but incompatible": `feat/api-numeric` changes `getUser` to take a number and updates its own callers; `feat/web-profile` adds a new file calling `getUser("u2")`. Each type-checks alone, the merge is clean, and the combination fails with `integration_type_error` at `src/web/profile.ts:2 TS2345`. The same happens through the CLI with a task's reported commit (`tests/integrate-e2e.test.ts`) |
| A true textual conflict is reported separately | "a true textual conflict is reported separately": `textual_conflict` in `src/shared/users.ts`, merged typecheck "skipped", no merged SHA claimed |
| Tested SHAs and logs are recorded | Exact base and branch SHAs asserted against `git rev-parse`; the run file holds the logs; the room record holds the SHAs and steps (`integrate-e2e`) |
| Developer working trees and main are unchanged | HEAD, local refs, `git status`, worktree count, and an uncommitted edit are compared before and after each run; the merged commit is on no branch; `userTreeUnchanged` is recorded |
| Unreachable or unpushed branches | "unreachable branches and unpushed commits are reported...", plus CLI exit 2 "NOT AVAILABLE" |
| Failing builds, consent, minimal environment, time limit | "build/test commands need consent...": refused without `allowRun`; a secret in the parent environment is not visible to the command; exit 2 and a timeout are recorded as `command_failed`; CLI `--run` without `--allow-run` is refused |
| Branch broken on its own is not blamed on the combination | "a branch that is broken on its own..." gives `branch_type_error` |
| Contract check of the merged code | "the merged code is checked against the approved contracts" gives `contract_violation` |
| Branch and task tracking, agent validation reports | `integrate-e2e`: `branch report` records commit, task and push state; `report_validation_result` through the daemon records `tests pass` |
| CI workflow is least-privilege | `integrate-e2e` "ci init writes a read-only workflow without secrets" |

- Results: `npm test` 171 passed, `npm run test:firebase` 35 passed, lint clean, build ok.
- Screenshot: `.hivelink/shots/8b-integration.png` (demo data).

Fixed along the way:
- Every CLI command used to load the TypeScript compiler. The checker is now loaded only for `check`, `contracts`, `hooks`, `integrate`, `branch` and `ci`. `--version` dropped from about 1.3 s to 0.7 to 1.0 s on this laptop, and parallel end-to-end tests stopped timing out.
- Tests now run at most 2 test files at once (`vitest.config.ts`), because this 4-core laptop starved timing-sensitive tests.
- One Firebase emulator concurrency test (Phase 2) failed once under load and passed on rerun.

## Limits
- Integration is TypeScript-aware. For other languages only the textual merge, the contract check (TypeScript only) and your own `--run` commands apply.
- Dependencies come from the developer's checkout (`node_modules` is found by walking up from the worktree). If a branch changes dependencies, run `npm ci` through `--run` or expect stale types.
- Integration needs the commits in the runner's clone. Teammates must push, and the runner must `git fetch`.
- `--run` commands are not sandboxed: they run with your permissions, a time limit and a minimal environment.
- The GitHub workflow has not been run on GitHub; it has only been generated and inspected. It needs the published CLI (Phase 7).
- Not live-tested in Antigravity yet.
