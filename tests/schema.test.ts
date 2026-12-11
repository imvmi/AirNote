import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { statements } from "../worker/statements";

describe("schema statements", () => {
  const sql = readFileSync("migrations/0001_initial.sql", "utf8");
  const list = statements(sql);
  it("keeps trigger bodies whole and makes every statement idempotent", () => {
    expect(list.some((s) => s.startsWith("PRAGMA"))).toBe(false);
    const triggers = list.filter((s) => /CREATE TRIGGER/.test(s));
    expect(triggers).toHaveLength(2);
    for (const t of triggers) expect(t).toMatch(/BEGIN[\s\S]*END$/);
    for (const s of list) expect(s).toMatch(/^CREATE \w+ IF NOT EXISTS /);
    expect(list.filter((s) => /CREATE TABLE/.test(s))).toHaveLength(7);
  });
});
