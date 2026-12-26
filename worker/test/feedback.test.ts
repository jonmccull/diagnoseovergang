import { afterEach, describe, expect, it, vi } from "vitest";
import { call, fakeDb, makeEnv, stubFetch, turnstile } from "./helpers";

const valid = {
  entryId: "borderline-f60-31",
  field: "whatChanged_nb",
  selectedText: "et utdrag",
  contextPrefix: "før ",
  contextSuffix: " etter",
  contentVersion: "abc1234",
  comment: "Dette bør presiseres.",
  email: "kliniker@example.no",
  role: "psykolog",
  consent: true,
  turnstileToken: "token",
};

const post = (env: Parameters<typeof call>[0], body: unknown, headers: Record<string, string> = {}) =>
  call(env, "/api/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.7", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

afterEach(() => vi.unstubAllGlobals());

describe("POST /api/feedback", () => {
  it("stores a valid submission and returns 201", async () => {
    stubFetch(turnstile(true));
    const { env, db } = makeEnv();
    const res = await post(env, valid);
    expect(res.status).toBe(201);
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0].sql).toMatch(/INSERT INTO feedback/);
    expect(db.calls[0].args).toContain("kliniker@example.no");
    expect(db.calls[0].args).toContain("borderline-f60-31");
  });

  it("stores a salted hash of the IP, never the IP itself", async () => {
    stubFetch(turnstile(true));
    const { env, db, kv } = makeEnv();
    await post(env, valid);
    const args = db.calls[0].args as string[];
    expect(args).not.toContain("203.0.113.7");
    expect(args[args.length - 1]).toMatch(/^[0-9a-f]{64}$/);
    expect([...kv.store.keys()].join(" ")).not.toContain("203.0.113.7");
  });

  it("hashes differently under a different salt", async () => {
    stubFetch(turnstile(true));
    const a = makeEnv();
    const b = makeEnv({ IP_HASH_SALT: "other" });
    await post(a.env, valid);
    await post(b.env, valid);
    expect(a.db.calls[0].args.at(-1)).not.toBe(b.db.calls[0].args.at(-1));
  });

  it.each([
    ["missing consent", { ...valid, consent: false }],
    ["no email", { ...valid, email: "" }],
    ["malformed email", { ...valid, email: "not-an-email" }],
    ["unknown role", { ...valid, role: "pasient" }],
    ["empty comment", { ...valid, comment: "" }],
    ["comment over 2000 chars", { ...valid, comment: "x".repeat(2001) }],
    ["selected text over 500 chars", { ...valid, selectedText: "x".repeat(501) }],
    ["entry id that is not a slug", { ...valid, entryId: "../../etc/passwd" }],
    ["no turnstile token", { ...valid, turnstileToken: "" }],
  ])("rejects %s with 400 and stores nothing", async (_name, body) => {
    const seen = stubFetch(turnstile(true));
    const { env, db } = makeEnv();
    const res = await post(env, body);
    expect(res.status).toBe(400);
    expect(db.calls).toHaveLength(0);
    expect(seen).toHaveLength(0); // rejected before Turnstile is even asked
  });

  it("rejects invalid JSON with 400", async () => {
    stubFetch(turnstile(true));
    const { env, db } = makeEnv();
    const res = await post(env, "{not json");
    expect(res.status).toBe(400);
    expect(db.calls).toHaveLength(0);
  });

  it("rejects an oversized body with 413, also without a Content-Length header", async () => {
    stubFetch(turnstile(true));
    const { env, db } = makeEnv();
    const big = JSON.stringify({ ...valid, padding: "x".repeat(20_000) });
    const res = await call(env, "/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: new Blob([big]).stream(),
      // @ts-expect-error duplex is required by Node for stream bodies
      duplex: "half",
    });
    expect(res.status).toBe(413);
    expect(db.calls).toHaveLength(0);
  });

  it("returns 403 and stores nothing when Turnstile says no", async () => {
    stubFetch(turnstile(false));
    const { env, db } = makeEnv();
    const res = await post(env, valid);
    expect(res.status).toBe(403);
    expect(db.calls).toHaveLength(0);
  });

  it("returns 403 when Turnstile cannot be reached", async () => {
    stubFetch(() => {
      throw new Error("network down");
    });
    const { env, db } = makeEnv();
    const res = await post(env, valid);
    expect(res.status).toBe(403);
    expect(db.calls).toHaveLength(0);
  });

  it("allows five submissions an hour per IP, then 429", async () => {
    stubFetch(turnstile(true));
    const { env, db } = makeEnv();
    for (let i = 0; i < 5; i++) expect((await post(env, valid)).status).toBe(201);
    expect((await post(env, valid)).status).toBe(429);
    expect(db.calls).toHaveLength(5);
    // another address is unaffected
    expect((await post(env, valid, { "CF-Connecting-IP": "198.51.100.9" })).status).toBe(201);
  });

  it("returns 500 without echoing the payload when storage fails", async () => {
    stubFetch(turnstile(true));
    const { env } = makeEnv({ FEEDBACK_DB: fakeDb({ fail: true }) });
    const res = await post(env, valid);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("kliniker@example.no");
  });

  it("never logs the email, the comment or the raw IP", async () => {
    stubFetch(turnstile(true));
    const logged: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...a) => void logged.push(a.join(" ")));
    const err = vi.spyOn(console, "error").mockImplementation((...a) => void logged.push(a.join(" ")));
    const { env } = makeEnv();
    await post(env, valid);
    stubFetch(turnstile(false));
    await post(env, valid);
    log.mockRestore();
    err.mockRestore();
    const all = logged.join("\n");
    expect(all).not.toContain("kliniker@example.no");
    expect(all).not.toContain("Dette bør presiseres.");
    expect(all).not.toContain("203.0.113.7");
  });
});
