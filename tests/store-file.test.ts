import { appendFileSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FileStore } from "@hivelink/server";
import { storeContract } from "./store-contract.js";

const newDir = () => mkdtempSync(join(tmpdir(), "hivelink-file-"));

storeContract(
  "file (host mode)",
  () => new FileStore(newDir()),
  async (s) => {
    const dir = (s as FileStore).dir;
    await s.close();
    return new FileStore(dir);
  },
);

describe("FileStore durability", () => {
  const owner = { uid: "ada", displayName: "Ada" };
  const ident = { memberId: "ada", displayName: "Ada", sessionId: "s1" };

  it("replays to identical state, including item ids and revisions", async () => {
    const dir = newDir();
    const a = new FileStore(dir);
    await a.createRoom({ roomId: "room_x", name: "X", owner, now: new Date() });
    const p = await a.postItem("room_x", ident, { requestId: "req-file-0001", kind: "decision", title: "T", body: "B" }, new Date());
    await a.close();
    const b = new FileStore(dir);
    expect(b.replayed).toBe(2);
    const items = await b.listItems("room_x", { sinceRevision: 0, limit: 10 });
    expect(items.items[0]).toEqual(p.item);
    // Idempotency survives the restart too.
    expect((await b.postItem("room_x", ident, { requestId: "req-file-0001", kind: "decision", title: "T", body: "B" }, new Date())).duplicate).toBe(true);
    await b.close();
  });

  it("discards a torn final line from a crash, but refuses a corrupted middle", async () => {
    const dir = newDir();
    const a = new FileStore(dir);
    await a.createRoom({ roomId: "room_t", name: "T", owner, now: new Date() });
    await a.close();
    appendFileSync(join(dir, "journal.jsonl"), '{"v":1,"op":"postItem","args":[');
    const b = new FileStore(dir);
    expect(b.replayed).toBe(1);
    expect(await b.getRevision("room_t")).toBe(1);
    await b.postItem("room_t", ident, { requestId: "req-file-0002", kind: "message", body: "after crash" }, new Date());
    await b.close();
    const c = new FileStore(dir);
    expect(await c.getRevision("room_t")).toBe(2);
    await c.close();

    const lines = readFileSync(join(dir, "journal.jsonl"), "utf8").split("\n");
    lines.splice(1, 0, "not json");
    writeFileSync(join(dir, "journal.jsonl"), lines.join("\n"));
    expect(() => new FileStore(dir)).toThrow(/corrupted at line 2/);
  });

  it("refuses to open a data directory that a live server is using", async () => {
    const dir = newDir();
    writeFileSync(join(dir, "server.lock"), String(process.ppid)); // live process, freshly written lock
    expect(() => new FileStore(dir)).toThrow(/Another HiveLink server/);
    writeFileSync(join(dir, "server.lock"), "999999"); // a dead process: stale lock is taken over
    const s = new FileStore(dir);
    await s.close();
    // Regression (seen live): the old server is gone but its pid now belongs to an unrelated,
    // running program. An old lock (not refreshed for a while) must not block the new server.
    writeFileSync(join(dir, "server.lock"), String(process.ppid));
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(dir, "server.lock"), old, old);
    const s2 = new FileStore(dir);
    await s2.close();
  });
});
