import { vi } from "vitest";
import worker from "../src/index";
import type { Bindings } from "../src/bindings";

// In-memory KV: just the calls the worker makes.
export function fakeKv(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    get: async (key: string, type?: string) => {
      const v = store.get(key);
      if (v === undefined) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  };
}

// In-memory D1: records every statement and its bound values.
export function fakeDb(opts: { fail?: boolean } = {}) {
  const calls: { sql: string; args: unknown[] }[] = [];
  return {
    calls,
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        run: async () => {
          if (opts.fail) throw new Error("D1 down");
          calls.push({ sql, args });
          return { meta: { changes: 1 } };
        },
      }),
    }),
  };
}

export function makeEnv(over: Partial<Record<keyof Bindings, unknown>> = {}) {
  const kv = fakeKv();
  const db = fakeDb();
  const env = {
    ICD_RELEASE: "2025-01",
    API_BASE: "https://id.who.int",
    ICD_CACHE: kv,
    FEEDBACK_DB: db,
    WHO_CLIENT_ID: "id",
    WHO_CLIENT_SECRET: "secret",
    TURNSTILE_SECRET: "ts-secret",
    IP_HASH_SALT: "salt",
    ...over,
  } as unknown as Bindings;
  return { env, kv: env.ICD_CACHE as unknown as ReturnType<typeof fakeKv>, db: env.FEEDBACK_DB as unknown as ReturnType<typeof fakeDb> };
}

const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

export function call(env: Bindings, path: string, init?: RequestInit) {
  return worker.fetch(
    new Request(`https://api.test${path}`, init) as never,
    env,
    ctx
  ) as Promise<Response>;
}

// Stub outbound fetch. Each handler gets the URL and returns a Response, or
// undefined to pass to the next; an unhandled URL fails the test loudly.
export function stubFetch(
  ...handlers: ((url: string, init?: RequestInit) => Response | undefined)[]
) {
  const seen: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    seen.push(url);
    for (const h of handlers) {
      const res = h(url, init);
      if (res) return res;
    }
    throw new Error(`unexpected outbound fetch: ${url}`);
  });
  return seen;
}

export const turnstile = (success: boolean) => (url: string) =>
  url.includes("turnstile/v0/siteverify")
    ? Response.json({ success })
    : undefined;
