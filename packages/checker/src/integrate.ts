import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redactSecrets } from "@hivelink/protocol";
import { runCheck } from "./check.js";
import { readLock, type ContractSet } from "./contracts.js";
import { typeErrors, type TypeError } from "./ts-check.js";

/**
 * Disposable integration of explicitly selected commits, on the developer's own machine.
 * - The developer's working tree, HEAD and branches are never modified (verified before and after).
 * - A detached Git worktree is created under <repo>/.hivelink/integrations/<runId> (ignored folder),
 *   so module resolution finds the checkout's own node_modules without links. It is removed afterwards.
 * - Merges happen only inside that worktree, on a detached HEAD: no branch is created, moved or pushed.
 * - Type checking and contract checks use the TypeScript compiler and never run repository code.
 *   Build and test commands run only with explicit consent (allowRun), with a time limit and a
 *   minimal environment (no ambient secrets). They run with the user's permissions: this is not a sandbox.
 */

export type FindingKind = "unreachable_ref" | "textual_conflict" | "integration_type_error" | "branch_type_error" | "contract_violation" | "command_failed" | "cleanup_failed";
export interface Finding {
  kind: FindingKind;
  message: string;
  files?: string[];
  branch?: string;
}
export interface Step {
  name: string;
  status: "pass" | "fail" | "skipped" | "error";
  ms: number;
  detail?: string;
}
export interface BranchInput {
  ref: string;
  /** Exact commit to integrate (for example from a teammate's branch report). Defaults to the ref's commit. */
  sha?: string;
  taskId?: string;
}
export interface IntegrateOptions {
  /** The developer's checkout (Git top level). */
  repo: string;
  base: string;
  branches: BranchInput[];
  /** Approved contracts for the contract check (skipped when absent). */
  contracts?: ContractSet | undefined;
  /** Build/test commands. Require allowRun. */
  commands?: string[];
  allowRun?: boolean;
  commandTimeoutMs?: number;
  /** Keep the worktree for inspection instead of removing it. */
  keep?: boolean;
  log?: (line: string) => void;
}
export interface IntegrationResult {
  runId: string;
  status: "pass" | "fail" | "conflict" | "error";
  base: { ref: string; sha: string };
  branches: { ref: string; sha: string; taskId?: string }[];
  mergedSha?: string;
  steps: Step[];
  findings: Finding[];
  summary: string;
  /** Full logs per step (redacted, capped), kept locally in the run file. */
  logs: { step: string; text: string }[];
  workspace: string;
  userTreeUnchanged: boolean;
  reportFile: string;
  at: string;
}

const OUTPUT_CAP = 200_000;

interface Ran {
  code: number | null;
  out: string;
  timedOut: boolean;
}

function exec(cmd: string, args: string[], cwd: string, opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number; shell?: boolean } = {}): Promise<Ran> {
  return new Promise((done) => {
    const p = spawn(cmd, args, { cwd, env: opts.env ?? process.env, shell: opts.shell ?? false, windowsHide: true });
    let out = "";
    let timedOut = false;
    const add = (c: Buffer) => {
      if (out.length < OUTPUT_CAP) out += c.toString();
    };
    p.stdout.on("data", add);
    p.stderr.on("data", add);
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          if (process.platform === "win32" && p.pid) spawn("taskkill", ["/T", "/F", "/PID", String(p.pid)], { windowsHide: true });
          else p.kill("SIGKILL");
        }, opts.timeoutMs)
      : undefined;
    p.on("error", (e) => {
      out += String(e.message);
    });
    p.on("close", (code) => {
      if (timer) clearTimeout(timer);
      done({ code, out, timedOut });
    });
  });
}

// The user's Git hooks must not run on the disposable merges: point hooks at a folder that does not exist.
const NO_HOOKS = join(tmpdir(), `hivelink-no-hooks-${randomBytes(4).toString("hex")}`);
const GIT_IDENTITY = ["-c", "user.name=HiveLink integration", "-c", "user.email=integration@hivelink.invalid", "-c", "commit.gpgsign=false", "-c", `core.hooksPath=${NO_HOOKS}`];
const git = (cwd: string, args: string[]) => exec("git", [...GIT_IDENTITY, ...args], cwd);

async function revParse(cwd: string, ref: string): Promise<string | undefined> {
  const r = await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  const sha = r.out.trim();
  return r.code === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : undefined;
}

/** HEAD, local branches and tags, and the working tree status: what must stay unchanged. */
async function userState(repo: string): Promise<string> {
  const [head, refs, status] = await Promise.all([git(repo, ["rev-parse", "HEAD"]), git(repo, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags"]), git(repo, ["status", "--porcelain=v1", "--untracked-files=all", "--ignored=no"])]);
  return [head.out.trim(), refs.out.trim(), status.out.trim()].join("\n--\n");
}

/** Environment for repository commands: enough to find tools, nothing that carries credentials. */
function minimalEnv(tmp: string): NodeJS.ProcessEnv {
  const keep = ["PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "ComSpec", "COMSPEC", "WINDIR", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "LANG", "TERM"];
  const env: NodeJS.ProcessEnv = {};
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
  return { ...env, CI: "true", HIVELINK_INTEGRATION: "1", TEMP: tmp, TMP: tmp, TMPDIR: tmp, HOME: tmp, USERPROFILE: tmp, npm_config_cache: join(tmp, "npm-cache") };
}

const errLine = (e: TypeError) => `${e.file ? `${e.file}:${e.line} ` : ""}TS${e.code}: ${e.message}`;

export async function runIntegration(o: IntegrateOptions): Promise<IntegrationResult> {
  const log = o.log ?? (() => undefined);
  if (o.commands?.length && !o.allowRun) throw new Error("Running build or test commands executes repository code with your permissions. Pass allowRun (--allow-run) to consent.");
  const runId = `int-${randomBytes(6).toString("hex")}`;
  const dir = join(o.repo, ".hivelink", "integrations");
  const workspace = join(dir, runId);
  const reportFile = join(dir, `${runId}.json`);
  const steps: Step[] = [];
  const findings: Finding[] = [];
  const logs: { step: string; text: string }[] = [];
  const at = new Date().toISOString();
  type StepResult = { status: Step["status"]; detail?: string } | void;
  const step = async (name: string, fn: () => Promise<StepResult> | StepResult) => {
    const t0 = Date.now();
    log(`> ${name}`);
    try {
      const r = (await fn()) ?? { status: "pass" as const };
      steps.push({ name, status: r.status, ms: Date.now() - t0, ...(r.detail ? { detail: r.detail.slice(0, 500) } : {}) });
      return r.status;
    } catch (e) {
      steps.push({ name, status: "error", ms: Date.now() - t0, detail: (e instanceof Error ? e.message : String(e)).slice(0, 500) });
      return "error" as const;
    }
  };
  const skip = (name: string, detail: string) => steps.push({ name, status: "skipped", ms: 0, detail });

  const before = await userState(o.repo);
  const baseSha = (await revParse(o.repo, o.base)) ?? "";
  const branches: { ref: string; sha: string; taskId?: string }[] = [];

  // 1. Every selected commit must exist in this clone. Nothing is fetched or pushed implicitly.
  await step("resolve commits", async () => {
    if (!baseSha) findings.push({ kind: "unreachable_ref", branch: o.base, message: `Base ${o.base} is not in this clone.` });
    for (const b of o.branches) {
      const sha = b.sha ? ((await revParse(o.repo, b.sha)) ?? "") : ((await revParse(o.repo, b.ref)) ?? "");
      branches.push({ ref: b.ref, sha, ...(b.taskId ? { taskId: b.taskId } : {}) });
      if (!sha) {
        findings.push({
          kind: "unreachable_ref",
          branch: b.ref,
          message: b.sha
            ? `Commit ${b.sha.slice(0, 12)} of ${b.ref} is not in this clone. If it is a teammate's work, they must push it (git push -u origin ${b.ref}) and you must fetch it (git fetch origin ${b.ref}). Unpushed commits on another computer cannot be integrated.`
            : `${b.ref} is not in this clone. Fetch it first (git fetch origin ${b.ref}); if it lives only on a teammate's computer, they must push it.`,
        });
      }
    }
    return findings.length ? { status: "fail", detail: `${findings.length} commit(s) not available` } : { status: "pass", detail: `base ${baseSha.slice(0, 12)}; ${branches.map((b) => `${b.ref}@${b.sha.slice(0, 12)}`).join(", ")}` };
  });

  let mergedSha: string | undefined;
  let created = false;
  if (!findings.length) {
    try {
      // 2. Disposable worktree on a detached HEAD at the base commit.
      const ok = await step("create disposable worktree", async () => {
        mkdirSync(dir, { recursive: true });
        const r = await git(o.repo, ["worktree", "add", "--detach", workspace, baseSha]);
        if (r.code !== 0) throw new Error(`git worktree add failed: ${r.out.trim()}`);
        created = true;
        return { status: "pass", detail: workspace };
      });
      if (ok !== "pass") throw new Error("no worktree");

      // 3. Type errors before merging: the base, then each branch alone, so the merge result can be classified.
      let baseErrors: TypeError[] | undefined;
      const branchErrors = new Map<string, Set<string>>();
      await step("typecheck base and each branch alone", async () => {
        baseErrors = typeErrors(workspace);
        if (!baseErrors) return { status: "skipped", detail: "no TypeScript in this repository" };
        for (const b of branches) {
          const co = await git(workspace, ["checkout", "--detach", "--quiet", b.sha]);
          if (co.code !== 0) throw new Error(`checkout ${b.ref} failed: ${co.out.trim()}`);
          branchErrors.set(b.ref, new Set((typeErrors(workspace) ?? []).map((e) => e.key)));
        }
        const back = await git(workspace, ["checkout", "--detach", "--quiet", baseSha]);
        if (back.code !== 0) throw new Error(`checkout base failed: ${back.out.trim()}`);
        return { status: "pass", detail: `base has ${baseErrors.length} type error(s); ${branches.map((b) => `${b.ref}: ${branchErrors.get(b.ref)?.size ?? 0}`).join(", ")}` };
      });

      // 4. Textual merge, one branch at a time, inside the worktree only.
      let conflict = false;
      await step("merge (textual)", async () => {
        for (const b of branches) {
          const r = await git(workspace, ["merge", "--no-ff", "--no-edit", "--quiet", b.sha]);
          logs.push({ step: `merge ${b.ref}`, text: redactSecrets(r.out) });
          if (r.code === 0) continue;
          const u = await git(workspace, ["diff", "--name-only", "--diff-filter=U"]);
          const files = u.out.split(/\r?\n/).filter(Boolean);
          await git(workspace, ["merge", "--abort"]);
          if (!files.length) throw new Error(`git merge ${b.ref} failed: ${r.out.trim().slice(0, 300)}`);
          conflict = true;
          const prior = branches.slice(0, branches.indexOf(b)).map((x) => x.ref);
          findings.push({ kind: "textual_conflict", branch: b.ref, files, message: `Git cannot merge ${b.ref} into ${[o.base, ...prior].join(" + ")}: conflicting edits in ${files.join(", ")}. Resolve it in a branch (rebase or merge), then integrate again.` });
          return { status: "fail", detail: `conflict in ${files.length} file(s)` };
        }
        mergedSha = (await git(workspace, ["rev-parse", "HEAD"])).out.trim();
        return { status: "pass", detail: `merged commit ${mergedSha.slice(0, 12)} (exists only in the disposable worktree)` };
      });

      if (conflict) {
        skip("typecheck merged result", "not run: the merge has textual conflicts");
        skip("contract check", "not run: the merge has textual conflicts");
        if (o.commands?.length) skip("commands", "not run: the merge has textual conflicts");
      } else {
        // 5. Semantic check: type errors that appear only in the combination.
        await step("typecheck merged result", () => {
          if (!baseErrors) return { status: "skipped", detail: "no TypeScript in this repository" };
          const baseKeys = new Set(baseErrors.map((e) => e.key));
          const merged = typeErrors(workspace) ?? [];
          const fresh = merged.filter((e) => !baseKeys.has(e.key));
          const own = fresh.filter((e) => [...branchErrors.values()].some((s) => s.has(e.key)));
          const combo = fresh.filter((e) => !own.includes(e));
          logs.push({ step: "typecheck merged result", text: merged.map(errLine).join("\n") });
          if (combo.length) {
            findings.push({
              kind: "integration_type_error",
              files: [...new Set(combo.map((e) => e.file))],
              message: `The branches merge cleanly but do not fit together: ${combo.length} type error(s) that none of them has alone. ${combo.slice(0, 8).map(errLine).join(" | ")}`,
            });
          }
          for (const b of branches) {
            const mine = own.filter((e) => branchErrors.get(b.ref)?.has(e.key));
            if (mine.length) findings.push({ kind: "branch_type_error", branch: b.ref, files: [...new Set(mine.map((e) => e.file))], message: `${b.ref} already has ${mine.length} type error(s) on its own: ${mine.slice(0, 5).map(errLine).join(" | ")}` });
          }
          return fresh.length ? { status: "fail", detail: `${combo.length} only in the combination, ${own.length} from individual branches, ${baseErrors.length} already on the base` } : { status: "pass", detail: `no new type errors (${baseErrors.length} already on the base)` };
        });

        // 6. Contract check on the merged tree.
        if (!o.contracts) skip("contract check", "no approved contracts available");
        else {
          await step("contract check", () => {
            const report = runCheck({ root: workspace, contracts: o.contracts!, lock: o.contracts!.source.kind === "live" ? readLock(workspace) : undefined });
            const errors = report.diagnostics.filter((d) => d.severity === "error");
            logs.push({ step: "contract check", text: errors.map((d) => `${d.code} [${d.contract}] ${d.file ?? ""}:${d.line ?? ""} ${d.message}`).join("\n") });
            if (errors.length) findings.push({ kind: "contract_violation", files: [...new Set(errors.map((d) => d.file ?? "").filter(Boolean))], message: `${errors.length} contract violation(s) in the merged code: ${errors.slice(0, 6).map((d) => `${d.file ?? ""}:${d.line ?? ""} ${d.code} ${d.contract}: ${d.message}`).join(" | ")}` });
            return errors.length ? { status: "fail", detail: report.summary.errors + " error(s)" } : { status: "pass", detail: `${report.bindings.length} binding(s) checked` };
          });
        }

        // 7. Build/test commands, only with consent.
        for (const cmd of o.commands ?? []) {
          await step(`run: ${cmd}`, async () => {
            const tmp = join(workspace, ".hivelink-tmp");
            mkdirSync(tmp, { recursive: true });
            const r = await exec(cmd, [], workspace, { env: minimalEnv(tmp), timeoutMs: o.commandTimeoutMs ?? 600_000, shell: true });
            const text = redactSecrets(r.out);
            logs.push({ step: `run: ${cmd}`, text });
            if (r.code === 0 && !r.timedOut) return { status: "pass", detail: "exit 0" };
            const tail = text.trim().split(/\r?\n/).slice(-12).join("\n");
            findings.push({ kind: "command_failed", message: `${cmd} ${r.timedOut ? `timed out after ${Math.round((o.commandTimeoutMs ?? 600_000) / 1000)} s` : `exited with ${r.code}`}. Last output:\n${tail}` });
            return { status: "fail", detail: r.timedOut ? "timed out" : `exit ${r.code}` };
          });
        }
      }
    } catch {
      /* recorded as a step error */
    } finally {
      // 8. Cleanup: remove the worktree and its Git metadata. Failures are reported, never hidden.
      if (created && !o.keep) {
        await step("cleanup", async () => {
          const r = await git(o.repo, ["worktree", "remove", "--force", workspace]);
          if (r.code !== 0) {
            rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
            await git(o.repo, ["worktree", "prune"]);
          }
          if (existsSync(workspace)) {
            findings.push({ kind: "cleanup_failed", message: `Could not remove the disposable worktree ${workspace}. Delete it, then run git worktree prune.`, files: [workspace] });
            return { status: "error", detail: "worktree left behind" };
          }
          return { status: "pass", detail: "worktree removed" };
        });
      } else if (created) skip("cleanup", `kept for inspection: ${workspace} (remove with git worktree remove --force)`);
    }
  }

  const after = await userState(o.repo);
  const userTreeUnchanged = before === after;
  const has = (k: FindingKind) => findings.some((f) => f.kind === k);
  const status: IntegrationResult["status"] = has("unreachable_ref") || steps.some((s) => s.status === "error" && s.name !== "cleanup") ? "error" : has("textual_conflict") ? "conflict" : findings.some((f) => f.kind !== "cleanup_failed") ? "fail" : "pass";
  const counts = (["textual_conflict", "integration_type_error", "branch_type_error", "contract_violation", "command_failed", "unreachable_ref"] as const).filter(has);
  const summary =
    status === "pass"
      ? `${branches.length} branch(es) merge cleanly and pass every check`
      : status === "conflict"
        ? `textual merge conflict (${findings.find((f) => f.kind === "textual_conflict")?.files?.length ?? 0} file(s))`
        : status === "error"
          ? has("unreachable_ref")
            ? "some commits are not available in this clone"
            : "the run could not complete"
          : `merges cleanly but fails: ${counts.join(", ").replace(/_/g, " ")}`;
  const result: IntegrationResult = { runId, status, base: { ref: o.base, sha: baseSha }, branches, ...(mergedSha ? { mergedSha } : {}), steps, findings, summary, logs, workspace, userTreeUnchanged, reportFile, at };
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(reportFile, JSON.stringify(result, null, 2));
  } catch {
    /* the result is still returned */
  }
  return result;
}

/** The checkout's current branch and commit, and whether that commit is on a remote (fetchable by teammates). Read-only. */
export async function branchInfo(root: string): Promise<{ branch: string; commit: string; pushed: boolean } | undefined> {
  const commit = await revParse(root, "HEAD");
  if (!commit) return undefined;
  const name = (await git(root, ["rev-parse", "--abbrev-ref", "HEAD"])).out.trim();
  const remote = await git(root, ["branch", "-r", "--contains", commit]);
  return { branch: name && name !== "HEAD" ? name : `detached@${commit.slice(0, 7)}`, commit, pushed: remote.code === 0 && remote.out.trim().length > 0 };
}

/** The room operation recording this run (logs stay local). */
export function integrationReportOp(r: IntegrationResult) {
  return {
    op: "integration.report" as const,
    runId: r.runId,
    status: r.status,
    base: { ref: r.base.ref.slice(0, 200), sha: r.base.sha || "0".repeat(40) },
    branches: r.branches.slice(0, 10).map((b) => ({ ref: b.ref.slice(0, 200), sha: b.sha, ...(b.taskId ? { taskId: b.taskId } : {}) })),
    ...(r.mergedSha ? { mergedSha: r.mergedSha } : {}),
    userTreeUnchanged: r.userTreeUnchanged,
    steps: r.steps.slice(0, 30).map((s) => ({ ...s, ...(s.detail ? { detail: s.detail.slice(0, 500) } : {}) })),
    findings: r.findings.slice(0, 50).map((f) => ({ kind: f.kind, message: f.message.slice(0, 1000), ...(f.files ? { files: f.files.slice(0, 30).map((x) => x.slice(0, 300)) } : {}), ...(f.branch ? { branch: f.branch.slice(0, 200) } : {}) })),
    summary: r.summary.slice(0, 300),
  };
}
