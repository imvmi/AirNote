import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, editRecord } from "../src/db";
import { startSync } from "../src/sync";
import { emptyDoc } from "../src/types";

const doc = Object.assign(new EventTarget(), { hidden: false });
vi.stubGlobal("window", new EventTarget());
vi.stubGlobal("document", doc);
vi.stubGlobal("navigator", { onLine: true });

let urls: string[] = [];
let changes: unknown[] = [];
/** 推进假时钟，再让 IndexedDB（用真实的 setImmediate）把排队的操作做完。 */
const tick = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(r));
};
const setHidden = (hidden: boolean) => {
  doc.hidden = hidden;
  doc.dispatchEvent(new Event("visibilitychange"));
};
const pulls = () => urls.filter((u) => u.includes("/changes")).length;
const pushes = () => urls.filter((u) => u.endsWith("/mutate")).length;

beforeEach(async () => {
  await db.records.clear();
  await db.meta.clear();
  urls = [];
  changes = [];
  doc.hidden = false;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      urls.push(url);
      if (url.endsWith("/mutate")) {
        const d = JSON.parse(String(init!.body));
        return Response.json({
          record: {
            id: d.id,
            kind: d.kind,
            data: d.data,
            version: d.baseVersion + 1,
            updated_at: new Date().toISOString(),
            deleted_at: null,
          },
        });
      }
      const body = { changes, cursor: changes.length, until: 0, more: false };
      changes = [];
      return Response.json(body);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
});

const note = async () => {
  const id = crypto.randomUUID();
  await db.records.put({
    id,
    kind: "note",
    data: { title: "", body: emptyDoc },
    version: 1,
    updated_at: new Date().toISOString(),
    deleted_at: null,
    dirty: false,
    mutationId: crypto.randomUUID(),
  });
  return id;
};

describe("sync schedule", () => {
  it("syncs on start, then backs off 1, 2, 5 minutes while nothing changes", async () => {
    const stop = startSync();
    await tick(0);
    expect(pulls()).toBe(1);
    await tick(59_000);
    expect(pulls()).toBe(1);
    await tick(1_000);
    expect(pulls()).toBe(2);
    await tick(120_000);
    expect(pulls()).toBe(3);
    await tick(299_000);
    expect(pulls()).toBe(3);
    await tick(1_000);
    expect(pulls()).toBe(4);
    // 拉到变化后回到 1 分钟。
    changes = [
      {
        id: crypto.randomUUID(),
        kind: "tag",
        data: { title: "t" },
        version: 1,
        updated_at: new Date().toISOString(),
        deleted_at: null,
      },
    ];
    await tick(300_000);
    expect(pulls()).toBe(5);
    await tick(60_000);
    expect(pulls()).toBe(6);
    stop();
  });
  it("stops while hidden and syncs at once when visible again", async () => {
    const stop = startSync();
    await tick(0);
    setHidden(true);
    await tick(3_600_000);
    expect(pulls()).toBe(1);
    setHidden(false);
    await tick(0);
    expect(pulls()).toBe(2);
    stop();
  });
  it("pushes 5 s after a pause, without pulling", async () => {
    const stop = startSync();
    await tick(0);
    const id = await note();
    await editRecord(id, { title: "a" });
    await tick(4_900);
    expect(pushes()).toBe(0);
    await tick(100);
    expect(pushes()).toBe(1);
    expect(pulls()).toBe(1);
    stop();
  });
  it("pushes at most every 10 s while typing continuously", async () => {
    const stop = startSync();
    await tick(0);
    const id = await note();
    for (let i = 0; i < 6; i++) {
      await editRecord(id, { title: "a" + i });
      await tick(2_000);
    }
    expect(pushes()).toBe(1);
    stop();
  });
  it("flushes pending edits when the page is hidden", async () => {
    const stop = startSync();
    await tick(0);
    const id = await note();
    await editRecord(id, { title: "离开前" });
    setHidden(true);
    await tick(0);
    expect(pushes()).toBe(1);
    expect((await db.records.get(id))?.dirty).toBe(false);
    stop();
  });
});
