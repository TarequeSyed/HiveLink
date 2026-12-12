import { describe, expect, it } from "vitest";
import { InviteCodeSchema, LIMITS, normalizeRemote, PostItemRequestSchema, redactSecrets, RepoIdentitySchema } from "@hivelink/protocol";

describe("protocol schemas", () => {
  it("accepts a valid request and rejects bad requestIds and oversize bodies", () => {
    expect(PostItemRequestSchema.safeParse({ requestId: "req-12345678", kind: "message", body: "hi" }).success).toBe(true);
    expect(PostItemRequestSchema.safeParse({ requestId: "short", kind: "message", body: "hi" }).success).toBe(false);
    expect(PostItemRequestSchema.safeParse({ requestId: "bad id with spaces", kind: "message", body: "hi" }).success).toBe(false);
    expect(PostItemRequestSchema.safeParse({ requestId: "req-12345678", kind: "message", body: "x".repeat(LIMITS.bodyMaxChars + 1) }).success).toBe(false);
  });

  it("normalizes invite codes and rejects malformed ones", () => {
    expect(InviteCodeSchema.parse("abcde-fghjk")).toBe("ABCDEFGHJK");
    expect(InviteCodeSchema.parse(" ABCDE FGHJK ")).toBe("ABCDEFGHJK");
    expect(InviteCodeSchema.parse("0OIL1-23456")).toBe("00111" + "23456");
    expect(InviteCodeSchema.safeParse("ABCDE-FGHJ").success).toBe(false);
    expect(InviteCodeSchema.safeParse("ABCDE-FGHJU").success).toBe(false); // U is not in the alphabet
  });
});

describe("repository identity", () => {
  it("normalizes SSH and HTTPS clones of the same repository to the same identity", () => {
    const expected = "github.com/acme/marklab";
    for (const r of [
      "git@github.com:Acme/Marklab.git",
      "https://github.com/acme/marklab.git",
      "https://github.com/acme/marklab/",
      "ssh://git@github.com/acme/marklab.git",
      "https://user:secret-token@github.com/acme/marklab.git",
    ]) {
      expect(normalizeRemote(r)).toBe(expected);
    }
    expect(normalizeRemote("https://gitlab.example.com:8443/team/app.git")).toBe("gitlab.example.com:8443/team/app");
  });

  it("never lets credentials through to the server schema", () => {
    const n = normalizeRemote("https://ghp_abcdefghijklmnop1234@github.com/acme/marklab.git");
    expect(n).toBe("github.com/acme/marklab");
    expect(RepoIdentitySchema.safeParse({ remote: "https://user:pw@github.com/a/b" }).success).toBe(false);
    expect(normalizeRemote("")).toBeUndefined();
    expect(normalizeRemote("not a url")).toBeUndefined();
  });
});

describe("redactSecrets", () => {
  it("masks bearer tokens, hl_ tokens, API keys and private keys but keeps normal text", () => {
    const out = redactSecrets("see Bearer abcdefghijklmnop and hl_abcdefghijklmnopqrstuv and apiKey=abcdef123 ok");
    expect(out).not.toMatch(/abcdefghijklmnop/);
    expect(out).toContain("see");
    expect(redactSecrets("userId is a string")).toBe("userId is a string");
    expect(redactSecrets("-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----")).toBe("[REDACTED]");
  });
});
