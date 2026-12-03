import { describe, expect, test } from "bun:test";
import { CouchbaseClient, CouchbaseError, DuplicateKeyError } from "../src/db/couchbase";

describe("CouchbaseClient transient error handling", () => {
  test("retries transient bulk-get error (12008) and succeeds", async () => {
    const client = new CouchbaseClient();
    const origFetch = globalThis.fetch;
    let calls = 0;

    globalThis.fetch = (async () => {
      calls++;
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            status: "errors",
            errors: [{ code: 12008, msg: "Error performing bulk get operation - cause: Unable to complete action after 1 attempts" }],
          }),
          { status: 500 }
        );
      }
      return new Response(
        JSON.stringify({ status: "success", results: [{ id: "usr_test" }] }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    try {
      const user = await client.get<{ id: string }>("users", "usr::usr_test");
      expect(calls).toBe(2);
      expect(user?.id).toBe("usr_test");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("throws CouchbaseError after exhausting retries on persistent 12008", async () => {
    const client = new CouchbaseClient();
    const origFetch = globalThis.fetch;
    let calls = 0;

    globalThis.fetch = (async () => {
      calls++;
      return new Response(
        JSON.stringify({
          status: "errors",
          errors: [{ code: 12008, msg: "Error performing bulk get operation" }],
        }),
        { status: 500 }
      );
    }) as unknown as typeof fetch;

    try {
      await expect(client.get("users", "usr::usr_test")).rejects.toThrow(CouchbaseError);
      expect(calls).toBe(3);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("does not retry DuplicateKeyError (12009)", async () => {
    const client = new CouchbaseClient();
    const origFetch = globalThis.fetch;
    let calls = 0;

    globalThis.fetch = (async () => {
      calls++;
      return new Response(
        JSON.stringify({
          status: "errors",
          errors: [{ code: 12009, msg: "Duplicate key" }],
        }),
        { status: 409 }
      );
    }) as unknown as typeof fetch;

    try {
      await expect(client.insert("attendance", "att::usr_test::2026-11-25", {})).rejects.toThrow(
        DuplicateKeyError
      );
      expect(calls).toBe(1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("wraps non-JSON HTTP error pages in CouchbaseError instead of SyntaxError", async () => {
    const client = new CouchbaseClient();
    const origFetch = globalThis.fetch;

    globalThis.fetch = (async () =>
      new Response("<html>502 Bad Gateway</html>", { status: 502 })) as unknown as typeof fetch;

    try {
      await expect(client.get("users", "usr::usr_test")).rejects.toThrow(CouchbaseError);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

import { Hono } from "hono";
import { createRateLimiter } from "../src/middleware/rateLimit";

describe("rateLimiter client identification", () => {
  test("ignores spoofed x-forwarded-for headers", async () => {
    const app = new Hono();
    app.use("*", createRateLimiter({ windowMs: 60_000, maxRequests: 2 }));
    app.get("/ping", (c) => c.json({ ok: true }));

    const mockEnv = { requestIP: () => ({ address: "127.0.0.1" }) };
    const r1 = await app.request("/ping", { headers: { "x-forwarded-for": "10.0.0.1" } }, mockEnv);
    const r2 = await app.request("/ping", { headers: { "x-forwarded-for": "10.0.0.2" } }, mockEnv);
    const r3 = await app.request("/ping", { headers: { "x-forwarded-for": "10.0.0.3" } }, mockEnv);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
  });
});
