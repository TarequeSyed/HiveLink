import { describe, expect, it } from "vitest";
import { LIMITS, PostItemRequestSchema, redactSecrets } from "@hivelink/protocol";

describe("protocol schemas", () => {
  it("accepts a valid request and rejects bad requestIds and oversize bodies", () => {
    expect(PostItemRequestSchema.safeParse({ requestId: "req-12345678", kind: "message", body: "hi" }).success).toBe(true);
    expect(PostItemRequestSchema.safeParse({ requestId: "short", kind: "message", body: "hi" }).success).toBe(false);
    expect(PostItemRequestSchema.safeParse({ requestId: "bad id with spaces", kind: "message", body: "hi" }).success).toBe(false);
    expect(
      PostItemRequestSchema.safeParse({ requestId: "req-12345678", kind: "message", body: "x".repeat(LIMITS.bodyMaxChars + 1) }).success,
    ).toBe(false);
  });
});

describe("redactSecrets", () => {
  it("masks bearer tokens, hl_ tokens, API keys and private keys but keeps normal text", () => {
    const text = "see Bearer abcdefghijklmnop and hl_abcdefghijklmnopqrstuv and apiKey=abcdef123 ok";
    const out = redactSecrets(text);
    expect(out).not.toMatch(/abcdefghijklmnop/);
    expect(out).toContain("see");
    expect(redactSecrets("userId is a string")).toBe("userId is a string");
    expect(redactSecrets("-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----")).toBe("[REDACTED]");
  });
});
