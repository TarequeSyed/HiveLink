# ADR 0008: Branch-aware integration (Phase 6)

1. **Runs on a developer's machine, never on the room server.** The host is someone's laptop, so the server must not run anyone's repository code. `hivelink integrate` is run by a person, on commits they select. Agents can read the results and report their own branches, but no MCP tool executes repository code.
2. **Disposable worktree, detached HEAD.**
   - A `git worktree` shares the clone's objects, so creating one is fast and needs no network. It lives under the already-ignored `.hivelink/integrations/`, which lets TypeScript and Node find the checkout's `node_modules` by walking up the folders.
   - Rejected: links to `node_modules`, because deleting a Windows junction recursively could delete the real folder.
   - Merges happen on a detached HEAD inside the worktree, so no ref is created, moved or pushed. The user's Git hooks are disabled for these merges.
   - Before and after every run, HEAD, local refs and tags, and `git status` are compared and the result is recorded.
3. **Textual versus semantic.** The textual merge runs first. A conflict stops the run, and no type or contract result is claimed. When the merge is clean, the base and each branch are type-checked alone before the merged tree is checked. Errors are matched by file, code and message (not line), and classified three ways:
   - already on the base: ignored;
   - already in a branch alone: `branch_type_error`;
   - only in the combination: `integration_type_error`, the "merges cleanly but doesn't fit" case.
4. **Code execution only with consent.**
   - Typecheck and contract checks use the compiler and execute nothing.
   - `--run` needs `--allow-run`. It runs with a per-command time limit (the whole process tree is killed), a minimal environment without credentials, a temporary HOME and TEMP, and capped, redacted output.
   - This is not a sandbox, and the docs and CLI say so.
5. **Exact commits.** Branches named by task use the commit the teammate reported, not whatever the branch points at now. Missing commits are reported with the push and fetch steps needed. Nothing is fetched implicitly.
6. **Results are shared; logs stay local.** The room gets the SHAs, steps, findings and summary (bounded sizes), and the dashboard shows them. Full logs stay in the run file on the runner's machine.
7. **CI is optional and least-privilege.** The generated workflow has `contents: read` only and uses no secrets. It installs with `--ignore-scripts` and runs the type check and `hivelink check --offline --strict`. HiveLink never changes branch protection; making the check required is the owner's choice.
