import "fake-indexeddb/auto";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { db, editRecord } from "../src/db";
import { sync, preserveConflict } from "../src/sync";
import { emptyDoc, type LocalRecord } from "../src/types";
vi.stubGlobal("window", new EventTarget());
vi.stubGlobal("navigator", { onLine: true });
const make = (): LocalRecord => ({
  id: crypto.randomUUID(),
  kind: "note",
  data: { title: "本地", body: emptyDoc },
  version: 1,
  updated_at: new Date().toISOString(),
  deleted_at: null,
  dirty: true,
  mutationId: crypto.randomUUID(),
});
beforeEach(async () => {
  await db.records.clear();
  await db.assets.clear();
  await db.meta.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
});
describe("offline synchronization invariants", () => {
  it("preserves local content on remote delete conflict", async () => {
    const local = make();
    await db.records.put(local);
    await preserveConflict(local.id, {
      ...local,
      data: { title: "远端", body: emptyDoc },
      version: 2,
      deleted_at: new Date().toISOString(),
    });
    const rows = await db.records.toArray();
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === local.id)?.deleted_at).toBeTruthy();
    const copy = rows.find((r) => r.data.conflictOf === local.id)!;
    expect(copy.data.title).toBe("本地 · 冲突副本");
    expect(copy.dirty).toBe(true);
    expect(copy.deleted_at).toBeNull();
  });
  it("does not clear edits made while upload is in flight", async () => {
    const local = make();
    await db.records.put(local);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/me")) return Response.json({ username: "owner" });
        if (url.endsWith("/mutate")) {
          await editRecord(local.id, { title: "上传期间的新修改" });
          return Response.json({ record: { ...local, version: 2 } });
        }
        return Response.json({ changes: [], cursor: 0, until: 0, more: false });
      }),
    );
    await sync();
    const current = await db.records.get(local.id);
    expect(current?.data.title).toBe("上传期间的新修改");
    expect(current?.dirty).toBe(true);
    expect(current?.version).toBe(2);
  });
  it("keeps everything on a 401 that is not a confirmed session expiry (proxy, portal)", async () => {
    const local = make();
    await db.records.put(local);
    await db.meta.put({ key: "cursor", value: 12 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "expired" }, { status: 401 })),
    );
    await sync();
    expect((await db.records.get(local.id))?.dirty).toBe(true);
    expect((await db.meta.get("cursor"))?.value).toBe(12);
  });
  it("clears synced data but keeps drafts when the server says the session is invalid", async () => {
    const draft = make();
    const synced = { ...make(), dirty: false };
    await db.records.bulkPut([draft, synced]);
    const blob = new Blob(["x"]);
    await db.assets.bulkPut([
      { id: "kept", blob, mime: "image/png", uploaded: false, createdAt: 0 },
      { id: "cached", blob, mime: "image/png", uploaded: true, createdAt: 0 },
    ]);
    await db.records.update(draft.id, {
      data: {
        ...draft.data,
        body: {
          type: "doc",
          content: [{ type: "image", attrs: { assetId: "kept" } }],
        },
      },
    });
    await db.meta.bulkPut([
      { key: "cursor", value: 12 },
      { key: "signedIn", value: true },
    ]);
    const expired = vi.fn();
    window.addEventListener("session-expired", expired);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { error: "请登录后继续同步", code: "session_invalid" },
          { status: 401 },
        ),
      ),
    );
    await sync();
    window.removeEventListener("session-expired", expired);
    expect((await db.records.toArray()).map((r) => r.id)).toEqual([draft.id]);
    expect((await db.assets.toArray()).map((a) => a.id)).toEqual(["kept"]);
    expect((await db.meta.get("cursor"))?.value).toBeUndefined();
    expect((await db.meta.get("signedIn"))?.value).toBe(false);
    expect(expired).toHaveBeenCalledTimes(1);
  });
  it("retains data across IndexedDB close and reopen", async () => {
    const local = make();
    await db.records.put(local);
    db.close();
    await db.open();
    expect((await db.records.get(local.id))?.mutationId).toBe(local.mutationId);
  });
});

describe("focused editor conflicts", () => {
  it("creates a copy if remote changes arrive before the next keystroke", async () => {
    const { saveBody } = await import("../src/db");
    const original = make();
    original.dirty = false;
    await db.records.put({
      ...original,
      version: 2,
      data: {
        title: "远端内容",
        body: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "远端修改" }],
            },
          ],
        },
      },
    });
    const next = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "本地未提交修改" }],
        },
      ],
    };
    const id = await saveBody(original.id, next, 1, emptyDoc);
    expect(id).not.toBe(original.id);
    expect((await db.records.get(original.id))?.data.title).toBe("远端内容");
    expect((await db.records.get(id))?.data.conflictOf).toBe(original.id);
  });
});

describe("explicit conflict resolution", () => {
  it("keeps the chosen body and image references while retaining the rejected copy in trash", async () => {
    const { resolveConflict } = await import("../src/db");
    const original = { ...make(), dirty: false };
    const imageId = crypto.randomUUID();
    const copy = {
      ...make(),
      data: {
        title: "本地 · 冲突副本",
        conflictOf: original.id,
        body: {
          type: "doc",
          content: [{ type: "image", attrs: { assetId: imageId } }],
        },
      },
    };
    await db.records.bulkPut([original, copy]);
    await resolveConflict(copy, original, "copy");
    const result = await db.records.get(original.id),
      rejected = await db.records.get(copy.id);
    expect(result?.data.body).toEqual(copy.data.body);
    expect(result?.data.conflictOf).toBeUndefined();
    expect(result?.dirty).toBe(true);
    expect(rejected?.deleted_at).toBeTruthy();
    expect(rejected?.data.body).toEqual(copy.data.body);
  });
  it("does not resurrect a deleted original when the user chooses the original version", async () => {
    const { resolveConflict } = await import("../src/db");
    const original = {
      ...make(),
      dirty: false,
      deleted_at: new Date().toISOString(),
    };
    const copy = {
      ...make(),
      data: { title: "副本", body: emptyDoc, conflictOf: original.id },
    };
    await db.records.bulkPut([original, copy]);
    await resolveConflict(copy, original, "original");
    expect(await db.records.get(original.id)).toEqual(original);
    expect((await db.records.get(copy.id))?.deleted_at).toBeTruthy();
  });
  it("rejects stale comparisons without changing either record", async () => {
    const { resolveConflict } = await import("../src/db");
    const original = make();
    const copy = {
      ...make(),
      data: { title: "副本", body: emptyDoc, conflictOf: original.id },
    };
    await db.records.bulkPut([original, copy]);
    await editRecord(original.id, { title: "比较期间更新" });
    const latest = await db.records.get(original.id);
    await expect(resolveConflict(copy, original, "copy")).rejects.toThrow(
      "内容已经变化",
    );
    expect(await db.records.get(original.id)).toEqual(latest);
    expect(await db.records.get(copy.id)).toEqual(copy);
  });
});
