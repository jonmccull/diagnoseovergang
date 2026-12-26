import { afterEach, describe, expect, it, vi } from "vitest";
import derived from "../../schema/derived-codes.json";
import { purgeExpiredFeedback } from "../src/cron";
import { entityKey } from "../src/lib/who";
import { call, makeEnv, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const who = (opts: { entityStatus?: number } = {}) => (url: string) => {
  if (url.includes("/connect/token"))
    return Response.json({ access_token: "tok", expires_in: 3600 });
  if (url.includes("/mms/codeinfo/"))
    return Response.json({ code: "6B41", stemId: "http://id.who.int/icd/release/11/2025-01/mms/585833559" });
  if (url.includes("/mms/585833559"))
    return opts.entityStatus
      ? new Response("down", { status: opts.entityStatus })
      : Response.json({
          "@id": "http://id.who.int/icd/release/11/2025-01/mms/585833559",
          code: "6B41",
          title: { "@value": "Complex post traumatic stress disorder" },
          definition: { "@value": "Official definition text." },
          source: "http://id.who.int/icd/entity/585833559",
        });
  return undefined;
};

describe("GET /api/health", () => {
  it("reports the pinned release", async () => {
    const { env } = makeEnv();
    const res = await call(env, "/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "diagnoseovergang-api", release: "2025-01" });
  });
});

describe("CORS", () => {
  const origin = async (o: string) => {
    const { env } = makeEnv();
    const res = await call(env, "/api/health", { headers: { Origin: o } });
    return res.headers.get("Access-Control-Allow-Origin");
  };
  it("allows the site, www, the Pages host, its previews and localhost", async () => {
    for (const o of [
      "https://diagnoseovergang.no",
      "https://www.diagnoseovergang.no",
      "https://diagnoseovergang.pages.dev",
      "https://abc123.diagnoseovergang.pages.dev",
      "http://localhost:4321",
    ])
      expect(await origin(o)).toBe(o);
  });
  it("gives no header to other origins, including lookalikes", async () => {
    for (const o of [
      "https://evil.example",
      "https://diagnoseovergang.no.evil.example",
      "https://evildiagnoseovergang.no",
      "http://diagnoseovergang.no",
      "https://diagnoseovergangxno",
    ])
      expect(await origin(o)).toBeNull();
  });
});

describe("GET /api/icd/entity/:code", () => {
  it("refuses a code outside the derived set without calling WHO", async () => {
    const seen = stubFetch();
    const { env } = makeEnv();
    const res = await call(env, "/api/icd/entity/1A00");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe("outside_scope");
    expect(seen).toHaveLength(0);
  });

  it("fetches from WHO on a cache miss, normalises to https and caches the result", async () => {
    stubFetch(who());
    const { env, kv } = makeEnv();
    const res = await call(env, "/api/icd/entity/6b41"); // lower case is accepted
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, string>;
    expect(body.code).toBe("6B41");
    expect(body.title).toBe("Complex post traumatic stress disorder");
    expect(body.uri).toBe("https://id.who.int/icd/release/11/2025-01/mms/585833559");
    expect(body.browserUrl).toContain("icd.who.int/browse/2025-01/mms/en#585833559");
    expect(body.release).toBe("2025-01");
    expect(kv.store.has(entityKey("2025-01", "6B41"))).toBe(true);
  });

  it("asks WHO for English and never for another language", async () => {
    const langs: (string | null)[] = [];
    stubFetch((url, init) => {
      if (!url.includes("/connect/token"))
        langs.push(new Headers(init?.headers).get("Accept-Language"));
      return who()(url);
    });
    const { env } = makeEnv();
    await call(env, "/api/icd/entity/6B41");
    expect(langs.length).toBeGreaterThan(0);
    expect(new Set(langs)).toEqual(new Set(["en"]));
  });

  it("serves the cached copy without calling WHO", async () => {
    const seen = stubFetch();
    const { env, kv } = makeEnv();
    kv.store.set(entityKey("2025-01", "6B41"), JSON.stringify({ code: "6B41", title: "cached" }));
    const res = await call(env, "/api/icd/entity/6B41");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { title: string }).title).toBe("cached");
    expect(seen).toHaveLength(0);
  });

  it("returns 503 with a Norwegian message when WHO is down and nothing is cached", async () => {
    stubFetch(who({ entityStatus: 500 }));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { env, kv } = makeEnv();
    const res = await call(env, "/api/icd/entity/6B41");
    err.mockRestore();
    expect(res.status).toBe(503);
    expect(((await res.json()) as { message_nb: string }).message_nb).toMatch(/Kunne ikke hente/);
    expect(kv.store.has(entityKey("2025-01", "6B41"))).toBe(false);
  });
});

describe("derived code set", () => {
  it("holds only ICD-11 codes: no titles, no ICD-10 pairing", () => {
    expect(Object.keys(derived).sort()).toEqual(["codes", "generatedFrom"]);
    for (const c of derived.codes) expect(c).toMatch(/^[0-9A-Z]{2,5}(\.[0-9A-Z]{1,2})?$/);
    expect(derived.codes.some((c) => /^F\d/.test(c))).toBe(false);
  });
});

describe("retention job", () => {
  it("blanks email and IP hash on rows older than twelve months, and nothing else", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { env, db } = makeEnv();
    const before = Date.now();
    await purgeExpiredFeedback(env);
    log.mockRestore();
    expect(db.calls).toHaveLength(1);
    const { sql, args } = db.calls[0];
    expect(sql).toMatch(/UPDATE feedback\s+SET email = '', ip_hash = NULL\s+WHERE created_at < \? AND email <> ''/);
    expect(sql).not.toMatch(/DELETE|comment|status/);
    const cutoff = new Date(args[0] as string).getTime();
    const year = 365 * 24 * 60 * 60 * 1000;
    expect(Math.abs(before - year - cutoff)).toBeLessThan(5000);
  });
});
