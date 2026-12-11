import { db, getMeta, setMeta } from "./db";
import {
  assetIds,
  needsSync,
  type RecordItem,
  type LocalRecord,
} from "./types";
export type SyncState = {
  phase: "idle" | "syncing" | "offline" | "auth" | "error";
  message: string;
  lastSync?: string;
};
let state: SyncState = { phase: "idle", message: "等待同步" };
const listeners = new Set<() => void>();
export const subscribeSync = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const syncSnapshot = () => state;
function status(phase: SyncState["phase"], message: string) {
  state = { ...state, phase, message };
  listeners.forEach((fn) => fn());
}
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: any = {},
  ) {
    super(message);
  }
}
export async function api(path: string, init?: RequestInit) {
  let r: Response;
  try {
    r = await fetch("/api" + path, {
      signal: AbortSignal.timeout(20000),
      ...init,
      headers: { "Content-Type": "application/json", ...init?.headers },
    });
  } catch {
    throw new ApiError(0, "暂时无法连接，内容已保存在本机");
  }
  let d: any;
  try {
    d = await r.json();
  } catch {
    throw new ApiError(r.status, "服务暂时不可用，请稍后重试");
  }
  if (!r.ok) throw new ApiError(r.status, d.error || "请求失败", d);
  return d;
}
let running: Promise<void> | undefined;
export async function sync() {
  if (running) return running;
  const work = async () => {
    if (!navigator.onLine) {
      status("offline", "离线 · 内容保存在本机");
      return;
    }
    status("syncing", "正在同步");
    try {
      await api("/me");
      const dirty = (await db.records.toArray()).filter(needsSync);
      for (const sent of dirty) {
        try {
          for (const id of assetIds(sent.data.body)) {
            const a = await db.assets.get(id);
            if (a && !a.uploaded) {
              const r = await fetch("/api/assets/" + id, {
                method: "PUT",
                signal: AbortSignal.timeout(120000),
                headers: { "Content-Type": a.mime },
                body: a.blob,
              });
              if (!r.ok) {
                const d: any = await r.json();
                throw new ApiError(r.status, d.error);
              }
              await db.assets.update(id, { uploaded: true });
            }
          }
          const { record } = await api("/mutate", {
            method: "POST",
            body: JSON.stringify({
              id: sent.id,
              kind: sent.kind,
              data: sent.data,
              baseVersion: sent.version,
              mutationId: sent.mutationId,
              deleted: !!sent.deleted_at,
            }),
          });
          await db.transaction("rw", db.records, async () => {
            const current = await db.records.get(sent.id);
            if (!current) return;
            if (current.mutationId === sent.mutationId)
              await db.records.put({ ...record, dirty: false });
            else await db.records.put({ ...current, version: record.version });
          });
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) {
            await preserveConflict(sent.id, e.data.current);
            continue;
          }
          await db.records.update(sent.id, {
            error: e instanceof Error ? e.message : "同步失败",
          });
          throw e;
        }
      }
      let cursor = await getMeta("cursor", 0);
      let until: number | undefined;
      while (true) {
        const result = await api(
          `/changes?since=${cursor}${until !== undefined ? "&until=" + until : ""}`,
        );
        until = result.until;
        await db.transaction("rw", db.records, db.meta, async () => {
          for (const remote of result.changes as RecordItem[]) {
            const local = await db.records.get(remote.id);
            if (!local || (!local.dirty && remote.version > local.version))
              await db.records.put({ ...remote, dirty: false });
          }
          await setMeta("cursor", result.cursor);
        });
        cursor = result.cursor;
        if (!result.more) break;
      }
      const now = new Date().toISOString();
      await setMeta("lastSync", now);
      state = { ...state, lastSync: now };
      const remaining = (await db.records.toArray()).some(needsSync);
      status("idle", remaining ? "本机修改待同步" : "已同步");
      if (remaining) setTimeout(() => void sync(), 1500);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401)
        status("auth", "登录后继续同步");
      else
        status(
          navigator.onLine ? "error" : "offline",
          e instanceof ApiError ? e.message : "连接中断，内容已保存在本机",
        );
    }
  };
  running = (async () => {
    if (navigator.locks) await navigator.locks.request("qingjian-sync", work);
    else await work();
  })().finally(() => {
    running = undefined;
  });
  return running;
}
export async function preserveConflict(id: string, remote: RecordItem | null) {
  await db.transaction("rw", db.records, async () => {
    const current = await db.records.get(id);
    if (!current) return;
    if (current.kind === "note") {
      const copyId = crypto.randomUUID();
      const copy: LocalRecord = {
        ...current,
        id: copyId,
        version: 0,
        deleted_at: null,
        data: {
          ...current.data,
          title: (current.data.title || "未命名笔记") + " · 冲突副本",
          conflictOf: id,
        },
        dirty: true,
        mutationId: crypto.randomUUID(),
        error: undefined,
      };
      await db.records.put(copy);
    } else if (remote) {
      await db.records.put({
        ...current,
        version: remote.version,
        mutationId: crypto.randomUUID(),
      });
      return;
    }
    if (remote) await db.records.put({ ...remote, dirty: false });
    else await db.records.delete(id);
  });
}
export function startSync() {
  const onSync = () => void sync();
  const visible = () => {
    if (!document.hidden) onSync();
  };
  window.addEventListener("note-sync", onSync);
  window.addEventListener("online", onSync);
  window.addEventListener("offline", onSync);
  document.addEventListener("visibilitychange", visible);
  const interval = setInterval(() => {
    if (!document.hidden) onSync();
  }, 30000);
  void sync();
  return () => {
    clearInterval(interval);
    window.removeEventListener("note-sync", onSync);
    window.removeEventListener("online", onSync);
    window.removeEventListener("offline", onSync);
    document.removeEventListener("visibilitychange", visible);
  };
}
