import { describe, expect, it } from "vitest";
import { runDemo } from "../apps/cli/dist/demo.js";

describe("hivelink demo", () => {
  it("every expectation holds: drift caught, clean combo passes, interface mismatch and textual conflict told apart", async () => {
    const lines: string[] = [];
    const code = await runDemo({ print: (s) => lines.push(s) });
    const text = lines.join("\n");
    expect(text).not.toMatch(/\[UNEXPECTED\]/);
    expect(text).toMatch(/All 8 expectations held/);
    expect(code).toBe(0);
  }, 120_000);
});
