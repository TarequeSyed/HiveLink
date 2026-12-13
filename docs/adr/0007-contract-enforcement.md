# ADR 0007: Contract enforcement (Phase 5)

1. **The compiler, not regex.** Checks use the TypeScript compiler API. It resolves types through aliases, imports, generics, enums and inferred return types, then compares them with the contract's JSON Schema. Values are validated with Ajv 8. Neither one guesses meaning from names.
2. **Explicit bindings.** Code is tied to a contract either with a comment `// @hivelink CON-n@v` directly above the code, or by importing the generated `hivelink.contracts.ts`. Unbound code is never judged. This is why a private rename cannot cause a false violation, and why a contract with no bound code is reported as "not checked here", never as passed.
3. **Two sources, labeled.**
   - Live approved contracts come from the room.
   - The committed `hivelink.contracts.json` lock is used in CI and when the room is unreachable.
   - The report always says which source it used. When the lock replaces the room it adds `SNAPSHOT_STALE`, and when the lock differs from the room it adds `LOCK_STALE`.
4. **Declarations versus values.** A declared type must describe exactly the contract. An inferred value, such as what a handler returns, may be narrower but never outside it.
5. **Severities and exit codes.** An error exits 1. Warnings and unverified checks exit 1 only with `--strict`. Notes never fail. A check that cannot run exits 2, so scripts can't mistake "could not check" for "passed".
6. **Enforcement layers.**
   - The agent rules and `validate_implementation` are advisory.
   - The git pre-commit hook is local and can be bypassed with `--no-verify`.
   - `hivelink check --offline --strict` in CI with branch protection is the only real gate on merges. Turning that on is the owner's decision, and HiveLink never changes protection settings.
   - The Antigravity hook does not run checks: building a TypeScript program takes too long for its 5-second limit, and PreToolUse is unverified. It carries targeted notices instead.
7. **Results are shared.**
   - A check posts a `check.report` planning operation with the latest result per member and component, including the commit.
   - The dashboard shows "needs revalidation" when the checked version is older than the approved one.
   - The daemon tells a workspace, through the hook, when a contract version its lock builds on is superseded.
