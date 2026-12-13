import { describe, expect, it } from "vitest";
import { safeNext, verifyIdToken } from "../../src/routes/google";

const token = (claims: Record<string, unknown>) => `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
const good = { iss: "https://accounts.google.com", aud: "client", exp: 2_000_000_000, nonce: "n1", email: "a@b.c" };
const expect_ = { clientId: "client", nonce: "n1", issuers: ["https://accounts.google.com", "accounts.google.com"], now: 1_900_000_000_000 };

describe("Google sign-in checks", () => {
  it("takes only a page on this site to go back to", () => {
    expect(safeNext("/pair?code=ABCD-EFGH")).toBe("/pair?code=ABCD-EFGH");
    for (const bad of ["https://evil.example/", "//evil.example", "/\\evil.example", "pair", "", 42, undefined]) expect(safeNext(bad)).toBeNull();
  });

  it("reads an id_token for this client and this sign-in, and nothing else", () => {
    expect(verifyIdToken(token(good), expect_).email).toBe("a@b.c");
    expect(verifyIdToken(token({ ...good, aud: ["other", "client"], iss: "accounts.google.com" }), expect_).email).toBe("a@b.c");
    expect(() => verifyIdToken(undefined, expect_)).toThrow(/no id_token/);
    expect(() => verifyIdToken("garbage", expect_)).toThrow();
    expect(() => verifyIdToken(token({ ...good, aud: "other" }), expect_)).toThrow(/another client/);
    expect(() => verifyIdToken(token({ ...good, iss: "https://evil.example" }), expect_)).toThrow(/another issuer/);
    expect(() => verifyIdToken(token({ ...good, nonce: "n2" }), expect_)).toThrow(/nonce/);
    expect(() => verifyIdToken(token({ ...good, exp: 1_800_000_000 }), expect_)).toThrow(/expired/);
  });
});
