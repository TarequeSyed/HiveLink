import { describe, expect, it } from "vitest";
import { PlanningOpSchema, type PlanningState } from "@hivelink/protocol";
import { applyPlanningOp, diffSpecs, emptyPlanning, planningView, readiness, type Actor } from "@hivelink/server";

const T0 = Date.parse("2030-01-01T00:00:00.000Z");
const at = (min = 0) => new Date(T0 + min * 60_000);
const agent = (uid: string): Actor => ({ author: { memberId: uid, displayName: uid.toUpperCase(), sessionId: `s-${uid}` }, role: uid === "ada" ? "leader" : "member", human: false });
const leader: Actor = { author: { memberId: "ada", displayName: "ADA", sessionId: "human" }, role: "leader", human: true };

/** Applies ops in order and returns the final state plus each result. */
function run(ops: [Actor, Record<string, unknown>, number?][], start: PlanningState = emptyPlanning()) {
  let s = start;
  const results: Record<string, unknown>[] = [];
  for (const [actor, o, min] of ops) {
    const out = applyPlanningOp(s, PlanningOpSchema.parse(o), actor, at(min ?? 0));
    s = out.state;
    results.push(out.result);
  }
  return { s, results };
}
const expectError = (fn: () => unknown, code: string, msg?: RegExp) => {
  try {
    fn();
  } catch (e) {
    expect((e as { code?: string }).code).toBe(code);
    if (msg) expect((e as Error).message).toMatch(msg);
    return;
  }
  throw new Error(`expected ${code}`);
};
const apply = (s: PlanningState, actor: Actor, o: Record<string, unknown>, min = 0) => applyPlanningOp(s, PlanningOpSchema.parse(o), actor, at(min));

const userV1 = { type: "object", properties: { id: { type: "string" }, name: { type: "string" } }, required: ["id", "name"] };
const propose = (consumers = ["web"]) => ({ op: "contract.propose", name: "User", kind: "type", summary: "User record", spec: userV1, producers: ["api"], consumers });
const approve = (version = 1) => ({ op: "contract.decide", contractId: "CON-001", version, outcome: "approved", rationale: "agreed" });

describe("schema diff", () => {
  it("flags removed fields, type changes, new required fields and enum removals as breaking", () => {
    const next = { type: "object", properties: { id: { type: "number" }, email: { type: "string" } }, required: ["id", "email"] };
    const changes = diffSpecs("type", userV1, next);
    expect(changes).toEqual(
      expect.arrayContaining([
        { path: "$.id", change: "type changed from string to number", breaking: true },
        { path: "$.name", change: "field removed", breaking: true },
        { path: "$.email", change: "required field added", breaking: true },
      ]),
    );
    expect(diffSpecs("enum", { enum: ["a", "b"] }, { enum: ["a"] })).toEqual([{ path: "$", change: 'enum value "b" removed', breaking: true }]);
  });
  it("treats an optional field as non-breaking and description-only edits as descriptive", () => {
    const next = { ...userV1, properties: { ...userV1.properties, nick: { type: "string" } } };
    expect(diffSpecs("type", userV1, next)).toEqual([{ path: "$.nick", change: "optional field added", breaking: false }]);
    expect(diffSpecs("type", userV1, { ...userV1, description: "A user" })).toEqual([{ path: "$", change: "descriptive edit (no structural change detected)", breaking: false }]);
  });
  it("compares HTTP method and path", () => {
    const a = { method: "get", path: "/users/:id", response: userV1 };
    expect(diffSpecs("http", a, { ...a, method: "GET" }).some((c) => c.breaking)).toBe(false);
    expect(diffSpecs("http", a, { ...a })).toEqual([]);
    expect(diffSpecs("http", a, { ...a, path: "/Users/:id" })[0]).toMatchObject({ path: "path", breaking: true });
  });
});

describe("planning rules", () => {
  it("only the human leader can approve; agents (even the leader's) cannot", () => {
    const { s } = run([[agent("bo"), propose()]]);
    expectError(() => apply(s, agent("ada"), approve()), "FORBIDDEN", /Agents cannot approve/);
    expectError(() => apply(s, { ...leader, role: "member", author: { ...leader.author, memberId: "bo" } }, approve()), "FORBIDDEN");
    expect(apply(s, leader, approve()).state.contracts[0]!.versions[0]!.status).toBe("approved");
  });

  it("an unapproved or unacknowledged contract blocks readiness, with reasons", () => {
    const { s } = run([
      [agent("bo"), propose()],
      [agent("bo"), { op: "task.create", title: "Build user API", requiredContracts: ["CON-001@1"] }],
    ]);
    expect(readiness(s, s.tasks[0]!, at()).missing).toEqual(["CON-001@1 is not approved (review)"]);
    expectError(() => apply(s, agent("bo"), { op: "task.claim", taskId: "TASK-001" }), "CONFLICT", /not ready/);
    const s2 = apply(s, leader, approve()).state;
    expect(readiness(s2, s2.tasks[0]!, at()).missing).toEqual(["CON-001@1 not yet acknowledged by: web"]);
    const s3 = apply(s2, agent("cy"), { op: "contract.ack", contractId: "CON-001", version: 1, component: "web" }).state;
    expect(readiness(s3, s3.tasks[0]!, at())).toEqual({ ready: true, missing: [] });
    expect(planningView(s3, at()).tasks[0]!.status).toBe("ready");
  });

  it("a superseded (stale) contract blocks readiness until the task is updated", () => {
    const v2 = { ...userV1, properties: { ...userV1.properties, nick: { type: "string" } } };
    const { s } = run([
      [agent("bo"), propose([])],
      [leader, approve()],
      [agent("bo"), { op: "task.create", title: "UI", requiredContracts: ["CON-001@1"] }],
      [agent("bo"), { op: "contract.amend", contractId: "CON-001", baseVersion: 1, summary: "add nick", spec: v2 }],
      [leader, approve(2)],
    ]);
    expect(readiness(s, s.tasks[0]!, at()).missing[0]).toMatch(/CON-001@1 was superseded by v2/);
    expect(s.tasks[0]!.notes.at(-1)?.kind).toBe("stale");
    const s2 = apply(s, agent("bo"), { op: "task.update", taskId: "TASK-001", baseVersion: 1, requiredContracts: ["CON-001@2"] }).state;
    expect(readiness(s2, s2.tasks[0]!, at()).ready).toBe(true);
  });

  it("a breaking amendment lists impacted consumers and tasks and needs every consumer's ack before approval", () => {
    const v2 = { type: "object", properties: { id: { type: "number" } }, required: ["id"] };
    const { s, results } = run([
      [agent("bo"), propose(["web", "mobile"])],
      [agent("cy"), { op: "contract.ack", contractId: "CON-001", version: 1, component: "web" }],
      [agent("cy"), { op: "contract.ack", contractId: "CON-001", version: 1, component: "mobile" }],
      [leader, approve()],
      [agent("cy"), { op: "task.create", title: "Profile page", component: "web", requiredContracts: ["CON-001@1"] }],
      [agent("cy"), { op: "task.claim", taskId: "TASK-001" }],
      [agent("bo"), { op: "contract.amend", contractId: "CON-001", baseVersion: 1, summary: "numeric ids", spec: v2 }],
    ]);
    const amend = results.at(-1) as { breaking: boolean; changes: { path: string }[]; impact: { consumers: string[]; tasks: string[] } };
    expect(amend.breaking).toBe(true);
    expect(amend.changes.map((c) => c.path)).toEqual(["$.id", "$.name"]);
    expect(amend.impact).toEqual({ consumers: ["web", "mobile"], tasks: ["TASK-001"] });
    expectError(() => apply(s, leader, approve(2)), "CONFLICT", /needs acknowledgment from: web, mobile/);
    const acked = run(
      [
        [agent("cy"), { op: "contract.ack", contractId: "CON-001", version: 2, component: "web" }],
        [agent("dan"), { op: "contract.ack", contractId: "CON-001", version: 2, component: "mobile" }],
        [leader, approve(2)],
      ],
      s,
    ).s;
    expect(acked.contracts[0]!.versions.map((v) => v.status)).toEqual(["superseded", "approved"]);
    expect(acked.tasks[0]!.status).toBe("blocked"); // claimed work on the old version must be rechecked
  });

  it("rejects stale amendments with the current version", () => {
    const { s } = run([
      [agent("bo"), propose([])],
      [leader, approve()],
      [agent("bo"), { op: "contract.amend", contractId: "CON-001", baseVersion: 1, summary: "x", spec: { ...userV1, description: "d" } }],
    ]);
    try {
      apply(s, agent("cy"), { op: "contract.amend", contractId: "CON-001", baseVersion: 1, summary: "y", spec: { ...userV1, description: "e" } });
      throw new Error("expected STALE_REVISION");
    } catch (e) {
      expect(e).toMatchObject({ code: "STALE_REVISION", currentVersion: 2 });
    }
  });

  it("rejects dependency cycles and unknown dependencies", () => {
    const { s } = run([
      [agent("bo"), { op: "task.create", title: "A", planningOnly: true }],
      [agent("bo"), { op: "task.create", title: "B", planningOnly: true, dependsOn: ["TASK-001"] }],
    ]);
    expectError(() => apply(s, agent("bo"), { op: "task.update", taskId: "TASK-001", baseVersion: 1, dependsOn: ["TASK-002"] }), "INVALID_INPUT", /cycle: TASK-001 -> TASK-002 -> TASK-001/);
    expectError(() => apply(s, agent("bo"), { op: "task.update", taskId: "TASK-001", baseVersion: 1, dependsOn: ["TASK-001"] }), "INVALID_INPUT", /cycle/);
    expectError(() => apply(s, agent("bo"), { op: "task.create", title: "C", dependsOn: ["TASK-099"] }), "INVALID_INPUT", /Unknown dependency/);
    expect(readiness(s, s.tasks[1]!, at()).missing).toEqual(["TASK-001 is not completed (proposed)"]);
  });

  it("claims are exclusive while the lease lives and reclaimable after it expires", () => {
    const { s } = run([
      [agent("bo"), { op: "task.create", title: "A", planningOnly: true }],
      [agent("bo"), { op: "task.claim", taskId: "TASK-001", leaseMinutes: 30 }, 0],
    ]);
    expectError(() => apply(s, agent("cy"), { op: "task.claim", taskId: "TASK-001" }, 10), "CONFLICT", /claimed by BO/);
    expectError(() => apply(s, agent("cy"), { op: "task.progress", taskId: "TASK-001", status: "in_progress", note: "x" }, 10), "FORBIDDEN");
    expect(planningView(s, at(31)).tasks[0]!.status).toBe("ready");
    const s2 = apply(s, agent("cy"), { op: "task.claim", taskId: "TASK-001" }, 31).state;
    expect(s2.tasks[0]!.claim?.by.memberId).toBe("cy");
  });

  it("submit needs evidence, only the human leader completes, and completion unblocks dependents", () => {
    const { s } = run([
      [agent("bo"), { op: "task.create", title: "A", planningOnly: true }],
      [agent("bo"), { op: "task.create", title: "B", planningOnly: true, dependsOn: ["TASK-001"] }],
      [agent("bo"), { op: "task.claim", taskId: "TASK-001" }],
      [agent("bo"), { op: "task.submit", taskId: "TASK-001", evidence: ["npm test: 12 passed"] }],
    ]);
    expectError(() => apply(s, agent("ada"), { op: "task.complete", taskId: "TASK-001", note: "ok" }), "FORBIDDEN");
    const s2 = apply(s, leader, { op: "task.complete", taskId: "TASK-001", note: "ok" }).state;
    expect(readiness(s2, s2.tasks[1]!, at()).ready).toBe(true);
  });

  it("reservations block overlapping paths held by someone else and expire", () => {
    const { s } = run([[agent("bo"), { op: "resource.reserve", resource: "src/api", minutes: 30 }]]);
    expectError(() => apply(s, agent("cy"), { op: "resource.reserve", resource: "src/api/users.ts" }), "CONFLICT", /reserved by BO/);
    expect(apply(s, agent("cy"), { op: "resource.reserve", resource: "src/web" }).state.reservations).toHaveLength(2);
    expect(apply(s, agent("cy"), { op: "resource.reserve", resource: "src/api/users.ts" }, 31).state.reservations).toHaveLength(1);
  });

  it("caps proposal deliberation at three rounds, then escalates to the leader", () => {
    const { s } = run([
      [agent("bo"), { op: "proposal.create", title: "REST or GraphQL", body: "REST" }],
      [agent("cy"), { op: "proposal.review", proposalId: "PRO-001", verdict: "object", comment: "GraphQL" }],
      [agent("bo"), { op: "proposal.revise", proposalId: "PRO-001", baseVersion: 1, body: "REST v2" }],
      [agent("bo"), { op: "proposal.revise", proposalId: "PRO-001", baseVersion: 2, body: "REST v3" }],
    ]);
    expect(s.proposals[0]).toMatchObject({ status: "escalated", round: 3 });
    expectError(() => apply(s, agent("bo"), { op: "proposal.revise", proposalId: "PRO-001", baseVersion: 3, body: "v4" }), "CONFLICT", /waiting for the leader/);
    expect(apply(s, leader, { op: "proposal.decide", proposalId: "PRO-001", outcome: "approved", rationale: "REST" }).state.proposals[0]!.status).toBe("approved");
  });

  it("never mutates its input", () => {
    const s = emptyPlanning();
    const snapshot = JSON.stringify(s);
    apply(s, agent("bo"), { op: "task.create", title: "A" });
    expect(JSON.stringify(s)).toBe(snapshot);
  });
});
