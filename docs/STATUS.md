# Status: what is tested, and how

Version 0.1.1. "Live" means a real person used real software (Antigravity, real laptops, real Google sign-in). "Automated" means tests in this repository: real servers, daemons, CLI processes, Git and the TypeScript compiler, with simulated MCP clients in place of Antigravity.

## Tested live
| What | Evidence |
|---|---|
| Two Antigravity IDE windows exchanging decisions through HiveLink | `docs/antigravity-feasibility.md` |
| Two Windows laptops in different places, real Cloudflare tunnel, real Google sign-in, agents exchanging decisions and messages | `docs/PROGRESS.md`, 2026-12-12 |
| Dashboard (Overview, Memory, Activity), offline and reconnect | `docs/PROGRESS.md`, Phase 3 |
| Planning, Tasks and Contracts tabs used by the owner | `docs/PROGRESS.md`, Phase 4 update |
| npm package: `hivelink@0.1.0` published; a clean install from the registry runs (Windows) | `docs/PROGRESS.md`, release |
| `hivelink demo` run from the repository and from the installed package (Windows) | 8 of 8 expectations held |

## Tested by automation only
| What | Notes |
|---|---|
| Phase 4 MCP tools (proposals, contracts, tasks) | A two-agent negotiation demo through real MCP stdio adapters and daemons (`tests/mcp-integration.test.ts`). **Not yet run by a real Antigravity agent.** |
| Phase 5 `hivelink check`, `validate_implementation`, git hook | `tests/checker.test.ts`, `tests/check-e2e.test.ts`. The CLI was used live; **the MCP tool was not yet run by Antigravity.** |
| Phase 6 `hivelink integrate`, `report_validation_result`, `get_integration_status` | `tests/integrate*.test.ts`, plus `hivelink demo`. **The agent tools were not yet run by Antigravity.** |
| Firestore rules, including the rate limit | Firebase emulator (`npm run test:firebase`). **Publishing them to the live project is the owner's step.** |
| macOS and Linux | Only through GitHub Actions (`.github/workflows/ci.yml`: build, lint, tests, pack, install and `hivelink demo` on Ubuntu, macOS and Windows). Until that workflow has run green, treat macOS and Linux as **unconfirmed**. |
| Generated project workflow (`hivelink ci init`) | Generated and inspected; **not yet run on GitHub**. |

## Fixed robustness issues
- A Firebase emulator concurrency test failed once under load. Cause: room transactions gave up after Firestore's default 5 attempts. Now 25 attempts with backoff; the test passed 3 runs in a row and once while the full suite ran at the same time.
- Every CLI command loaded the TypeScript compiler. Now it is loaded on demand.

## Known limits
- Contract checks and integration type checks support TypeScript only.
- `hivelink integrate --run` executes repository code with your permissions (time limit and minimal environment). It is not a sandbox.
- Agents act only when their person prompts them; nothing wakes an idle agent.
- Google sign-ups cannot be rate-limited on the free Firebase plan; registry writes can, and are.

## Future scope (not built)
- Host handover to another teammate, and encrypted backups of the host's data.
- Agents reacting automatically to new proposals.
- Languages other than TypeScript in `hivelink check`.
