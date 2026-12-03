import { describe, expect, test } from "bun:test";
import { couchbase } from "../src/db/couchbase";
import { attendanceRouter } from "../src/routes/attendance";
import { biometricsRouter } from "../src/routes/biometrics";

describe("Attendance & Biometrics route edge cases", () => {
  test("POST /submit prioritizes device timezone over stored user timezone", async () => {
    const origGet = couchbase.get.bind(couchbase);
    const origInsert = couchbase.insert.bind(couchbase);

    couchbase.get = (async () => ({
      id: "usr_tztest01",
      type: "user",
      name: "Traveler",
      timezone: "America/New_York",
      hasBiometrics: true,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    })) as typeof couchbase.get;
    couchbase.insert = (async (_col, _key, doc) => doc) as typeof couchbase.insert;

    try {
      const res = await attendanceRouter.request("/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: "usr_tztest01",
          similarityScore: 0.92,
          verifiedOnDevice: true,
          timezone: "Asia/Tokyo",
        }),
      });
      const json = (await res.json()) as { timezone?: string };
      expect(res.status).toBe(201);
      expect(json.timezone).toBe("Asia/Tokyo");
    } finally {
      couchbase.get = origGet;
      couchbase.insert = origInsert;
    }
  });

  test("POST /enroll deletes new biometric doc if user update fails", async () => {
    const origGet = couchbase.get.bind(couchbase);
    const origUpsert = couchbase.upsert.bind(couchbase);
    const origDelete = couchbase.delete.bind(couchbase);
    const deletedKeys: string[] = [];

    couchbase.get = (async () => ({
      id: "usr_rbtest01",
      type: "user",
      name: "Rollback User",
      timezone: "UTC",
      hasBiometrics: false,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    })) as typeof couchbase.get;
    couchbase.upsert = (async (collection, _key, doc) => {
      if (collection === "users") {
        throw new Error("Simulated user upsert failure");
      }
      return doc;
    }) as typeof couchbase.upsert;
    couchbase.delete = (async (_col, key) => {
      deletedKeys.push(key);
      return true;
    }) as typeof couchbase.delete;

    try {
      const res = await biometricsRouter.request("/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: "usr_rbtest01",
          embedding: new Array(192).fill(0.05),
          consentGranted: true,
        }),
      });
      expect(res.status).toBe(500);
      expect(deletedKeys).toEqual(["bio::usr_rbtest01"]);
    } finally {
      couchbase.get = origGet;
      couchbase.upsert = origUpsert;
      couchbase.delete = origDelete;
    }
  });
});
