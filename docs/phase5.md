# Phase 5: Contract enforcement

> **Update (0.1.1):** the CLI is published on npm, and the generated workflow now installs it with `npm install -g hivelink --ignore-scripts`. Current tested status: `docs/STATUS.md`.

Decisions: `docs/adr/0007-contract-enforcement.md`.

## What it does
`hivelink check` uses the TypeScript compiler to compare this repository's code with the room's approved contracts. It reports each mismatch with:
- the contract and version;
- the file, line and JSON path;
- the expected and found values;
- the producers and consumers;
- a fix.

### Commands
| Command | Purpose |
|---|---|
| `hivelink check` | Check against the room's live approved contracts. If the room is unreachable, check against the committed lock and mark the snapshot stale. The result is posted to the room unless `--no-report` is given. |
| `hivelink check --offline --strict` | CI mode: only the committed `hivelink.contracts.json` is used, and warnings and unverified checks also fail. |
| `hivelink check --json` | Print the full machine-readable report. |
| `hivelink contracts pull` | Write `hivelink.contracts.json` (the lock) and `hivelink.contracts.ts` (the agreed TypeScript types). Commit both. |
| `hivelink hooks install` / `remove` | Add or remove a git pre-commit hook that runs `hivelink check --hook`. It never replaces a foreign hook without `--force`, and with `--force` it keeps a backup. |

### Exit codes
- **0:** pass.
- **1:** violations.
- **2:** the check could not run, for example no contracts are available or the lock is unreadable. An exit of 2 is never treated as a pass.

### For agents
- **`validate_implementation` (MCP tool):** runs the same check in the workspace through the daemon, posts the result to the room, and returns the diagnostics. The rules tell agents to call it before `submit_task` and to treat "unverified" as not checked.
- **Hook notices:** when the leader approves a new version of a contract that the workspace's lock builds on, the hook adds an action line: "CON-1 is now v3; this workspace builds on CON-1@1. Run hivelink contracts pull, update the code, then call validate_implementation."

### Dashboard
The Contracts tab shows each teammate's latest check per contract: passed, failed (with the number of errors), or not verified. It also shows the commit and time. A result checked against an older version is shown as "needs revalidation".

## Supported subset (TypeScript)
A binding is a comment `// @hivelink CON-n@v [response|request|errors]` directly above one of these:
- **An interface, type alias, class or enum:** the declared type must match the contract exactly. That covers properties, optionality, types, nested objects, arrays and enum values.
- **A function, or a const holding a function:** its awaited return type is compared with the response.
  - With an explicit return annotation, it must match exactly.
  - With an inferred type, the value may be narrower than the contract. For example, `role: "admin"` passes, but `"guest"` fails.
- **A const with a type:** the variable's type is compared.
- **A route call** such as `x.get("/path", handler)` (get, post, put, patch, delete, head or options): the method and path are compared (`:id`, `{id}` and `${id}` are equivalent), and the handler's returned value is compared with the response.
- **A `fetch(url, { method })` call:** the method and path are compared. A base URL taken from a variable is allowed.

Code that imports `hivelink.contracts.ts` is covered automatically. TypeScript errors in those files are reported as contract violations (`TS_ERROR`).

Contract specs can refer to other contracts with `{ "$ref": "CON-001" }`.

Only bound code is checked. Private local variables are never named by a contract, so renaming them cannot cause a violation, and a test proves it.

### Not supported: reported honestly, never as a pass
- **Fields typed `any` or `unknown`:** reported as `unverified`.
- **`oneOf`, `anyOf` or `allOf`, and unions of object types:** reported as a note.
- **`format`, such as uuid:** not checkable with types. Ajv contract tests validate it when given values.
- **Handlers that answer with `reply.send()` and return nothing:** reported as `unverified`.
- **Contracts with no bound code in this repository:** listed as "not checked here".
- **Other languages:** not supported.

## Diagnostic codes
| Code | Meaning |
|---|---|
| `MISSING_PROPERTY` | A required property is missing. A likely rename is suggested, for example "the code has uid". |
| `EXTRA_PROPERTY` | A property is not in the contract. Warning, or error when `additionalProperties: false`. |
| `TYPE_MISMATCH` | A value has the wrong type. |
| `ENUM_MISMATCH` | Enum values differ. |
| `OPTIONALITY` | Optional versus required differs. |
| `METHOD_MISMATCH`, `PATH_MISMATCH` | An HTTP route or call uses the wrong method or path. |
| `STALE_CONTRACT` | The code is bound to a superseded version. The fix lists the changes, with breaking ones marked. |
| `UNAPPROVED_CONTRACT`, `UNKNOWN_CONTRACT` | The bound version is not approved, or the contract doesn't exist. |
| `UNVERIFIABLE`, `UNSUPPORTED_BINDING` | HiveLink could not check this. |
| `SNAPSHOT_STALE` | The room was unreachable and the lock was used. |
| `LOCK_STALE`, `TYPES_OUTDATED` | The committed files are behind the room. |
| `TS_ERROR` | A type error in code that uses the generated types. |
| `UNBOUND_CONTRACT` | Note: no code here is bound to the contract. |

## CI
The workflow file comes with Phase 6. Until the CLI is published (Phase 7), a CI job needs this repository checked out next to the project. The step that enforces the contracts is:
```sh
hivelink check --offline --strict --no-report
```
This step is deterministic: it reads only the committed lock and the code. Hooks can be bypassed with `git commit --no-verify`. CI with branch protection is what enforces merges; the repository owner turns that on.

## Gate evidence (2026-12-13)
| Requirement | Test |
|---|---|
| Compatible demo implementations pass (backend type, route, handler and frontend fetch) | `tests/checker.test.ts` "passes a backend type, route and handler..." |
| Incompatible endpoint fails: wrong method, wrong path, and a fetch to a wrong path | "endpoint: ..." and "consumer: fetch to the wrong path" |
| Incompatible property fails (`uid` instead of `userId`) | "property: uid instead of userId", plus a handler returning `uid`, plus generated types misused (TS_ERROR) |
| Incompatible enum and type fail | "enum: an extra role value, and a plain string", "type: userId is a number", "a returned value may be narrower..." |
| Stale contract fails | "stale contract", plus the CLI e2e test after a breaking amendment is approved (STALE_CONTRACT, LOCK_STALE, TYPES_OUTDATED) |
| A private local variable rename produces no false violation | "renaming private local variables does not produce a violation" (identical reports) |
| Deterministic | "is deterministic", plus `--offline` reads only committed files |
| Bypass and failure behavior | `tests/check-e2e.test.ts`: the hook blocks a bad commit; `--no-verify` bypasses it; `check --offline --strict` still exits 1; fixing the code lets a commit through; foreign hooks are preserved; exit 2 when nothing can be checked |
| Diagnostic accuracy | Exact file, line, path, expected and found are asserted in the checker and CLI tests |
| Unsupported or stale explicitly marked | "an any-typed field is reported unverified", "contracts with no bound code...", "a stale snapshot (room unreachable)...", plus the CLI unreachable test |
| Drift and impact propagation, targeted notices, revalidation status | Daemon e2e: `validate_implementation` posts the result; after v3 is approved the workspace gets "CON-001 is now v3; this workspace builds on CON-001@1"; the dashboard shows "needs revalidation" |
| Real JSON Schema validation for contract tests | "validates real values against a contract with JSON Schema" (Ajv 8) |

- Results: `npm test` 158 passed, `npm run test:firebase` 35 passed, lint clean, build ok.
- Dashboard screenshot: `.hivelink/shots/6-contracts-breaking.png`, showing the Code checks section with demo data.

## Limits
- TypeScript only. Each check builds a TypeScript program, which takes about 1 to 2 seconds for a small project, so the Antigravity hook only carries notices; it does not run checks.
- Bindings are explicit comments or imports of the generated types. HiveLink does not guess which code implements a contract.
- Not live-tested in Antigravity yet. `validate_implementation` was exercised through the daemon in tests.
