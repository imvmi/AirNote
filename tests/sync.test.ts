import "fake-indexeddb/auto";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { db, editRecord } from "../src/db";
import { sync, preserveConflict, loadBody } from "../src/sync";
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
describe("metadata-only sync (bodies download on open)", () => {
  const doc = (text: string) => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });
  const serverNote = (id: string, version: number, text: string) => ({
    id,
    kind: "note" as const,
    data: { title: "标题" + version, body: doc(text), plain: text },
    version,
    updated_at: new Date().toISOString(),
    deleted_at: null,
  });
  const lite = (r: ReturnType<typeof serverNote>) => ({
    ...r,
    data: { title: r.data.title, summary: r.data.plain, imageCount: 0 },
  });
  it("stores unopened notes without body and refreshes notes already downloaded", async () => {
    const opened = serverNote(crypto.randomUUID(), 1, "旧正文");
    await db.records.put({ ...opened, dirty: false });
    const fresh = serverNote(crypto.randomUUID(), 1, "没打开过");
    const updated = serverNote(opened.id, 2, "新正文");
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        if (url.endsWith("/me")) return Response.json({ username: "owner" });
        if (url.includes("/records?"))
          return Response.json({ records: [updated] });
        return Response.json({
          changes: [lite(fresh), lite(updated)],
          cursor: 5,
          until: 5,
          more: false,
        });
      }),
    );
    await sync();
    expect(urls.some((u) => u.includes("/changes?lite=1"))).toBe(true);
    expect(urls.find((u) => u.includes("/records?"))).toContain(opened.id);
    expect(urls.find((u) => u.includes("/records?"))).not.toContain(fresh.id);
    const a = await db.records.get(fresh.id);
    expect(a?.partial).toBe(true);
    expect(a?.data.body).toBeUndefined();
    expect(a?.data.summary).toBe("没打开过");
    const b = await db.records.get(opened.id);
    expect(b?.partial).toBeFalsy();
    expect(b?.version).toBe(2);
    expect(b?.data.body).toEqual(doc("新正文"));
  });
  it("pushes metadata edits of an unopened note as partial and keeps the body on the server", async () => {
    const r = serverNote(crypto.randomUUID(), 3, "正文");
    await db.records.put({ ...lite(r), partial: true, dirty: false });
    await editRecord(r.id, { title: "改了标题" });
    let sent: any;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/me")) return Response.json({ username: "owner" });
        if (url.endsWith("/mutate")) {
          sent = JSON.parse(String(init!.body));
          return Response.json({
            record: {
              ...r,
              version: 4,
              data: { ...r.data, title: "改了标题" },
            },
          });
        }
        return Response.json({ changes: [], cursor: 0, until: 0, more: false });
      }),
    );
    await sync();
    expect(sent.partial).toBe(true);
    expect(sent.baseVersion).toBe(3);
    expect(sent.data.body).toBeUndefined();
    const current = await db.records.get(r.id);
    expect(current?.dirty).toBe(false);
    expect(current?.version).toBe(4);
  });
  it("loads a body into an unsynced metadata edit when the server version still matches", async () => {
    const r = serverNote(crypto.randomUUID(), 2, "服务器正文");
    await db.records.put({ ...lite(r), partial: true, dirty: false });
    await editRecord(r.id, { favorite: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ records: [r] })),
    );
    await loadBody(r.id);
    const current = await db.records.get(r.id);
    expect(current?.partial).toBe(false);
    expect(current?.dirty).toBe(true);
    expect(current?.data.favorite).toBe(true);
    expect(current?.data.body).toEqual(doc("服务器正文"));
  });
  it("takes the server version on conflict when the local note has no body", async () => {
    const r = serverNote(crypto.randomUUID(), 2, "正文");
    await db.records.put({ ...lite(r), partial: true, dirty: true });
    const remote = serverNote(r.id, 3, "别处的修改");
    await preserveConflict(r.id, remote);
    const rows = await db.records.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].version).toBe(3);
    expect(rows[0].dirty).toBe(false);
  });
});
describe("request-saving sync modes", () => {
  const empty = () =>
    Response.json({ changes: [], cursor: 0, until: 0, more: false });
  it("does not call /me before syncing", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return empty();
      }),
    );
    await sync();
    expect(urls).toEqual(["/api/changes?lite=1&since=0"]);
  });
  it("push mode uploads edits without pulling changes", async () => {
    const local = make();
    await db.records.put(local);
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return Response.json({
          record: { ...local, version: 2, dirty: undefined },
        });
      }),
    );
    await sync("push");
    expect(urls).toEqual(["/api/mutate"]);
    expect((await db.records.get(local.id))?.dirty).toBe(false);
  });
  it("push mode sends nothing when there are no local edits", async () => {
    const fetch = vi.fn(async () => empty());
    vi.stubGlobal("fetch", fetch);
    await sync("push");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("a full sync requested during a push still pulls afterwards", async () => {
    const local = make();
    await db.records.put(local);
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        if (url.endsWith("/mutate"))
          return Response.json({ record: { ...local, version: 2 } });
        return empty();
      }),
    );
    const push = sync("push");
    const full = sync("full");
    await Promise.all([push, full]);
    expect(urls).toEqual(["/api/mutate", "/api/changes?lite=1&since=0"]);
  });
  it("a non-session 401 on upload does not mark the record as failed", async () => {
    const local = make();
    await db.records.put(local);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "portal" }, { status: 401 })),
    );
    await sync();
    const current = await db.records.get(local.id);
    expect(current?.dirty).toBe(true);
    expect(current?.error).toBeUndefined();
  });
});
