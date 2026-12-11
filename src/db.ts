import Dexie, { type EntityTable } from "dexie";
import {
  assetIds,
  emptyDoc,
  isUnsavedBlank,
  needsSync,
  type LocalRecord,
  type Asset,
  type NoteData,
  type Kind,
} from "./types";
export const db = new Dexie("qingjian-v1") as Dexie & {
  records: EntityTable<LocalRecord, "id">;
  assets: EntityTable<Asset, "id">;
  meta: EntityTable<{ key: string; value: unknown }, "key">;
};
db.version(1).stores({
  records: "id,kind,updated_at,deleted_at",
  assets: "id,createdAt",
  meta: "key",
});
export async function createRecord(
  kind: Kind,
  data: Partial<NoteData> = {},
): Promise<string> {
  const id = crypto.randomUUID();
  await db.records.add({
    id,
    kind,
    data: {
      schemaVersion: 1,
      title: "",
      ...(kind === "note"
        ? { body: emptyDoc, notebookId: "inbox", tags: [] }
        : {}),
      ...data,
    },
    version: 0,
    updated_at: new Date().toISOString(),
    deleted_at: null,
    dirty: true,
    mutationId: crypto.randomUUID(),
  });
  triggerSync();
  return id;
}
/** 离开一篇从未同步、也什么都没写的新笔记时，直接从本机删掉。 */
export async function discardIfBlank(id: string) {
  await db.transaction("rw", db.records, async () => {
    const r = await db.records.get(id);
    if (r && isUnsavedBlank(r)) await db.records.delete(id);
  });
}
/** 启动时清理上次留下的空白新笔记；正被其他标签页打开的不动。 */
export async function discardStaleBlanks() {
  const blanks = (await db.records.toArray()).filter(isUnsavedBlank);
  for (const r of blanks) {
    if (!navigator.locks) {
      await discardIfBlank(r.id);
      continue;
    }
    await navigator.locks.request(
      "qingjian-edit-" + r.id,
      { ifAvailable: true },
      async (lock) => {
        if (lock) await discardIfBlank(r.id);
      },
    );
  }
}
export async function editRecord(
  id: string,
  data: Partial<NoteData>,
  deleted?: boolean,
) {
  await db.transaction("rw", db.records, async () => {
    const r = await db.records.get(id);
    if (!r) return;
    await db.records.put({
      ...r,
      data: { ...r.data, ...data },
      deleted_at:
        deleted === undefined
          ? r.deleted_at
          : deleted
            ? new Date().toISOString()
            : null,
      updated_at: new Date().toISOString(),
      dirty: true,
      mutationId: crypto.randomUUID(),
      error: undefined,
    });
  });
  triggerSync();
}
// 修改立刻存进本机，上传稍后合并进行：停顿 5 秒推送一次，持续输入时最多每 10 秒推送一次。
const PUSH_AFTER_IDLE = 5000,
  PUSH_AT_MOST = 10000;
let timer: ReturnType<typeof setTimeout> | undefined,
  firstEdit = 0;
function triggerSync() {
  const now = Date.now();
  if (!firstEdit) firstEdit = now;
  clearTimeout(timer);
  timer = setTimeout(
    flushEdits,
    Math.min(PUSH_AFTER_IDLE, firstEdit + PUSH_AT_MOST - now),
  );
}
/** 立刻推送还在等待的修改，例如页面切到后台或关闭前。 */
export function flushEdits() {
  clearTimeout(timer);
  timer = undefined;
  firstEdit = 0;
  window.dispatchEvent(new Event("note-push"));
}
/**
 * 清除本机的笔记、笔记本、标签、图片缓存和同步进度。
 * 只保留尚未同步的修改及其还没上传的图片，下次登录后自动上传。返回保留的条数。
 */
export async function clearLocalData(): Promise<number> {
  return db.transaction("rw", db.records, db.assets, db.meta, async () => {
    const drafts = (await db.records.toArray()).filter(needsSync);
    const keepIds = new Set(drafts.map((r) => r.id));
    const keepAssets = new Set(drafts.flatMap((r) => assetIds(r.data.body)));
    await db.records.filter((r) => !keepIds.has(r.id)).delete();
    await db.assets.filter((a) => a.uploaded || !keepAssets.has(a.id)).delete();
    await db.meta.clear();
    return drafts.length;
  });
}
export async function setMeta(key: string, value: unknown) {
  await db.meta.put({ key, value });
}
export async function getMeta<T>(key: string, fallback: T): Promise<T> {
  return ((await db.meta.get(key))?.value as T) ?? fallback;
}
export async function importImage(file: File): Promise<string> {
  if (
    !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type)
  )
    throw Error("请使用 JPG、PNG、WebP 或 GIF。HEIC 可先转换为 JPEG。");
  if (file.size > 20 * 1024 * 1024) throw Error("单张图片最大 20 MB");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(Error("图片无法解码"));
      i.src = url;
    });
    if (img.width * img.height > 40_000_000)
      throw Error("图片像素过大，请缩小后上传");
  } finally {
    URL.revokeObjectURL(url);
  }
  const id = crypto.randomUUID();
  await db.assets.add({
    id,
    blob: file,
    mime: file.type,
    uploaded: false,
    createdAt: Date.now(),
  });
  return id;
}
const downloading = new Map<string, Promise<Blob>>();
export async function imageBlob(id: string): Promise<Blob> {
  const local = await db.assets.get(id);
  if (local) return local.blob;
  if (!downloading.has(id))
    downloading.set(
      id,
      (async () => {
        const r = await fetch("/api/assets/" + id);
        if (!r.ok) {
          // 可能是会话失效，让同步流程去确认并清理。
          if (r.status === 401) window.dispatchEvent(new Event("note-sync"));
          throw Error(
            r.status === 401 ? "登录后可加载图片" : "图片尚未缓存，请联网重试",
          );
        }
        const blob = await r.blob();
        await db.assets.put({
          id,
          blob,
          mime: blob.type,
          uploaded: true,
          createdAt: Date.now(),
        });
        return blob;
      })().finally(() => downloading.delete(id)),
    );
  return downloading.get(id)!;
}
/** Preserve an editing buffer if a remote revision arrived while its editor kept focus. */
export async function saveBody(
  id: string,
  body: import("./types").DocNode,
  baseVersion: number,
  expectedBody: import("./types").DocNode,
) {
  const { validateData } = await import("../worker/validation");
  const canonical = (body: import("./types").DocNode) =>
    JSON.stringify(validateData("note", { title: "", body }).body);
  let result = id;
  await db.transaction("rw", db.records, async () => {
    const r = await db.records.get(id);
    if (!r) return;
    if (
      (r.version > baseVersion &&
        canonical(r.data.body!) !== canonical(expectedBody)) ||
      r.deleted_at
    ) {
      result = crypto.randomUUID();
      await db.records.put({
        ...r,
        id: result,
        version: 0,
        deleted_at: null,
        data: {
          ...r.data,
          body,
          title: (r.data.title || "未命名笔记") + " · 冲突副本",
          conflictOf: id,
        },
        dirty: true,
        mutationId: crypto.randomUUID(),
        error: undefined,
      });
    } else
      await db.records.put({
        ...r,
        data: { ...r.data, body },
        updated_at: new Date().toISOString(),
        dirty: true,
        mutationId: crypto.randomUUID(),
        error: undefined,
      });
  });
  triggerSync();
  return result;
}

/** Apply the user's choice only if both compared snapshots are still current. */
export async function resolveConflict(
  copy: LocalRecord,
  original: LocalRecord | undefined,
  keep: "original" | "copy",
) {
  if (!original || copy.data.conflictOf !== original.id)
    throw Error("请先同步原笔记，再处理冲突");
  await db.transaction("rw", db.records, async () => {
    const currentCopy = await db.records.get(copy.id),
      currentOriginal = await db.records.get(original.id);
    const unchanged = (
      current: LocalRecord | undefined,
      snapshot: LocalRecord,
    ) =>
      current &&
      current.version === snapshot.version &&
      current.mutationId === snapshot.mutationId &&
      JSON.stringify(current.data) === JSON.stringify(snapshot.data) &&
      current.deleted_at === snapshot.deleted_at;
    if (!unchanged(currentCopy, copy) || !unchanged(currentOriginal, original))
      throw Error("内容已经变化，请重新比较最新版本");
    const now = new Date().toISOString();
    if (keep === "copy")
      await db.records.put({
        ...currentOriginal!,
        data: {
          ...copy.data,
          title: copy.data.title.replace(/ · 冲突副本$/, ""),
          conflictOf: undefined,
        },
        deleted_at: null,
        updated_at: now,
        dirty: true,
        mutationId: crypto.randomUUID(),
        error: undefined,
      });
    await db.records.put({
      ...currentCopy!,
      deleted_at: now,
      updated_at: now,
      dirty: true,
      mutationId: crypto.randomUUID(),
      error: undefined,
    });
  });
  triggerSync();
  return original.id;
}
