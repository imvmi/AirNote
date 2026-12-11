import { clearLocalData, db, flushEdits, getMeta, setMeta } from "./db";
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
// 启动时读出上次同步时间，状态图标的提示里要用。
void getMeta<string | undefined>("lastSync", undefined).then((lastSync) => {
  if (!lastSync || state.lastSync) return;
  state = { ...state, lastSync };
  listeners.forEach((fn) => fn());
});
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
  if (!r.ok) {
    // 其他请求发现会话失效时，交给同步流程统一清理。
    if (isSessionInvalid(r.status, d) && !["/me", "/logout"].includes(path))
      window.dispatchEvent(new Event("note-sync"));
    throw new ApiError(r.status, d.error || "请求失败", d);
  }
  return d;
}
/** 服务器明确表示会话失效（过期、已退出或密码已更换）。断网、代理或门户页的 401 不算。 */
export const isSessionInvalid = (status: number, data: any) =>
  status === 401 && data?.code === "session_invalid";
/**
 * 会话失效：清除本机笔记和图片缓存，只保留未同步的草稿，然后回到登录页。
 * 重新登录后同步会自动上传这些草稿。
 */
async function expireSession() {
  const kept = await clearLocalData();
  await setMeta("signedIn", false);
  window.dispatchEvent(new CustomEvent("session-expired", { detail: kept }));
}
/**
 * full：推送本机修改，再拉取服务器变化。push：只推送，用于编辑中的定时上传，
 * 服务器变化留给下一次定时同步去拉，每次保存只调用一次接口。
 */
export type SyncMode = "full" | "push";
let running: Promise<void> | undefined;
let queued: { mode: SyncMode; promise: Promise<void> } | undefined;
/** 最近一次完整同步拉到的变化条数，定时同步据此决定下次间隔。 */
let lastPulled = 0;
export const pulledInLastSync = () => lastPulled;
export function sync(mode: SyncMode = "full"): Promise<void> {
  if (running) {
    // 正在同步时再次请求：排一次在后面，期间的多次请求合并，任一次要求拉取就拉取。
    if (queued) {
      if (mode === "full") queued.mode = "full";
    } else {
      const next = { mode, promise: Promise.resolve() };
      next.promise = running
        .catch(() => {})
        .then(() => {
          queued = undefined;
          return sync(next.mode);
        });
      queued = next;
    }
    return queued.promise;
  }
  const work = async () => {
    if (!navigator.onLine) {
      status("offline", "离线 · 内容保存在本机");
      return;
    }
    const dirty = (await db.records.toArray()).filter(needsSync);
    // 只推送且没有待上传的修改：什么都不用做，不发请求。
    if (mode === "push" && !dirty.length) return;
    status("syncing", "正在同步");
    try {
      // 不再单独调用 /me 检查登录：/mutate 和 /changes 在会话失效时同样返回 session_invalid。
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
                const d: any = await r.json().catch(() => ({}));
                throw new ApiError(r.status, d.error || "图片上传失败", d);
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
              // 正文没下载时只改了元数据，服务器沿用同一版本的正文。
              ...(sent.partial ? { partial: true } : {}),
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
          // 登录问题与这条记录无关，不在记录上标错误。
          if (e instanceof ApiError && e.status === 401) throw e;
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
      if (mode === "push") {
        const remaining = (await db.records.toArray()).some(needsSync);
        status("idle", remaining ? "本机修改待同步" : "已同步");
        if (remaining) setTimeout(() => void sync("push"), 1500);
        return;
      }
      let pulled = 0;
      let cursor = await getMeta("cursor", 0);
      let until: number | undefined;
      while (true) {
        const result = await api(
          `/changes?lite=1&since=${cursor}${until !== undefined ? "&until=" + until : ""}`,
        );
        until = result.until;
        const changes = result.changes as RecordItem[];
        pulled += changes.length;
        // 本机已经下载过正文的笔记（打开过或设为离线可用）有新版本时，连正文一起更新。
        const loaded = new Set(
          (await db.records.bulkGet(changes.map((c) => c.id)))
            .filter((r) => r && r.kind === "note" && !r.partial && !r.dirty)
            .map((r) => r!.id),
        );
        const full = await fetchRecords(
          changes
            .filter((c) => loaded.has(c.id) && !c.data.purged)
            .map((c) => c.id),
        );
        await db.transaction("rw", db.records, db.meta, async () => {
          for (const change of changes) {
            const local = await db.records.get(change.id);
            if (change.data.purged) {
              // 别处已彻底删除。本机有未同步的修改则保留，推送时会转成冲突副本。
              if (local && !local.dirty) await db.records.delete(change.id);
              continue;
            }
            const fetched = full.get(change.id);
            const remote: LocalRecord =
              fetched && fetched.version >= change.version
                ? { ...fetched, dirty: false }
                : {
                    ...change,
                    dirty: false,
                    ...(change.kind === "note" ? { partial: true } : {}),
                  };
            if (!local || (!local.dirty && remote.version > local.version))
              await db.records.put(remote);
          }
          await setMeta("cursor", result.cursor);
        });
        cursor = result.cursor;
        if (!result.more) break;
      }
      lastPulled = pulled;
      const now = new Date().toISOString();
      await setMeta("lastSync", now);
      state = { ...state, lastSync: now };
      const remaining = (await db.records.toArray()).some(needsSync);
      status("idle", remaining ? "本机修改待同步" : "已同步");
      if (remaining) setTimeout(() => void sync("push"), 1500);
    } catch (e) {
      if (e instanceof ApiError && isSessionInvalid(e.status, e.data)) {
        status("auth", "登录已失效");
        await expireSession();
      } else if (e instanceof ApiError && e.status === 401)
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
/** 按 id 下载完整记录（含正文），每次最多 50 条。 */
async function fetchRecords(ids: string[]): Promise<Map<string, RecordItem>> {
  const out = new Map<string, RecordItem>();
  for (let i = 0; i < ids.length; i += 50) {
    const { records } = await api(
      "/records?ids=" + ids.slice(i, i + 50).join(","),
    );
    for (const r of records as RecordItem[]) out.set(r.id, r);
  }
  return out;
}
const loading = new Map<string, Promise<void>>();
/**
 * 下载笔记正文并缓存到本机。本机只改过元数据、还没同步时，只要服务器仍是同一版本，
 * 就把正文补进本机记录，保留未同步的修改。
 */
export function loadBody(id: string): Promise<void> {
  if (!loading.has(id))
    loading.set(
      id,
      (async () => {
        const remote = (await fetchRecords([id])).get(id);
        if (!remote) throw Error("这篇笔记在服务器上已不存在");
        await db.transaction("rw", db.records, async () => {
          const local = await db.records.get(id);
          if (!local || !local.partial) return;
          if (!local.dirty) {
            if (remote.version >= local.version)
              await db.records.put({ ...remote, dirty: false });
          } else if (remote.version === local.version)
            await db.records.put({
              ...local,
              partial: false,
              data: { ...local.data, body: remote.data.body },
            });
        });
      })().finally(() => loading.delete(id)),
    );
  return loading.get(id)!;
}
/** 彻底删除回收站里的全部笔记。返回删除篇数。 */
export function emptyTrash(): Promise<number> {
  return purgeTrashed();
}
/** 彻底删除回收站里的某一篇笔记。返回删除篇数（0 表示期间已被恢复或已不存在）。 */
export function purgeNote(id: string): Promise<number> {
  return purgeTrashed(id);
}
/** 彻底删除回收站里的笔记（指定 id 时只删这一篇），并清理这些笔记独占的本机图片缓存。 */
async function purgeTrashed(only?: string): Promise<number> {
  if (!navigator.onLine) throw Error("彻底删除需要联网");
  await sync();
  const trashed = (await db.records.toArray()).filter(
    (r) =>
      r.kind === "note" &&
      r.deleted_at &&
      (only === undefined || r.id === only),
  );
  if (trashed.some((r) => r.dirty)) throw Error("还有未同步的修改，请稍后重试");
  let count = 0;
  const removedAssets = new Set<string>(),
    dropped = new Set<string>();
  for (let i = 0; i < trashed.length; i += 100) {
    const batch = trashed.slice(i, i + 100);
    const result = await api("/purge", {
      method: "POST",
      body: JSON.stringify({ ids: batch.map((r) => r.id) }),
    });
    (result.removedAssets as string[]).forEach((a) => removedAssets.add(a));
    await db.transaction("rw", db.records, async () => {
      for (const id of result.purged as string[]) {
        const r = await db.records.get(id);
        if (r && r.deleted_at && !r.dirty) {
          assetIds(r.data.body).forEach((a) => dropped.add(a));
          await db.records.delete(id);
          count++;
        }
      }
    });
  }
  await db.transaction("rw", db.records, db.assets, async () => {
    const used = new Set(
      (await db.records.toArray()).flatMap((r) => assetIds(r.data.body)),
    );
    for (const a of await db.assets.toArray()) {
      if (dropped.has(a.id) && !used.has(a.id)) await db.assets.delete(a.id);
      // 服务器删掉了、本机仍有笔记在用的图片，下次同步重新上传。
      else if (removedAssets.has(a.id) && a.uploaded)
        await db.assets.update(a.id, { uploaded: false });
    }
  });
  return count;
}
export async function preserveConflict(id: string, remote: RecordItem | null) {
  await db.transaction("rw", db.records, async () => {
    const current = await db.records.get(id);
    if (!current) return;
    if (current.kind === "note" && current.partial) {
      // 没有正文就做不了冲突副本：只改过标题、标签等元数据，以服务器版本为准。
      if (remote) await db.records.put({ ...remote, dirty: false });
      else await db.records.delete(id);
      return;
    }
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
/** 没有新变化时，定时同步的间隔逐步拉长：1 分钟、2 分钟、5 分钟。 */
const POLL_INTERVALS = [60000, 120000, 300000];
/**
 * 同步时机：
 * - 页面可见时定时同步，一有变化或本机操作就回到 1 分钟；页面隐藏时不同步。
 * - 页面切到后台或关闭前，先把还在等待的修改推送上去。
 * - 回到页面、恢复联网、手动同步时立刻完整同步一次。
 * - 编辑时只推送（停顿 5 秒或最多 10 秒一次），服务器变化留给定时同步去拉。
 */
export function startSync() {
  let level = 0,
    poll: ReturnType<typeof setTimeout> | undefined,
    nextAt = 0,
    stopped = false;
  const schedule = () => {
    clearTimeout(poll);
    poll = undefined;
    if (stopped || document.hidden) return;
    nextAt = Date.now() + POLL_INTERVALS[level];
    poll = setTimeout(() => void run(), POLL_INTERVALS[level]);
  };
  const run = async (reset = false) => {
    clearTimeout(poll);
    poll = undefined;
    if (reset) level = 0;
    if (document.hidden) return;
    await sync("full");
    level =
      reset || pulledInLastSync() > 0
        ? 0
        : Math.min(level + 1, POLL_INTERVALS.length - 1);
    schedule();
  };
  const onSync = () => void run(true);
  const onPush = () => {
    void sync("push");
    // 有本机操作：下次拉取不晚于 1 分钟后，但不因持续输入而一直推迟。
    level = 0;
    if (!poll || nextAt - Date.now() > POLL_INTERVALS[0]) schedule();
  };
  const onOffline = () => void sync();
  const visible = () => {
    if (document.hidden) {
      clearTimeout(poll);
      poll = undefined;
      flushEdits();
    } else void run(true);
  };
  const leaving = () => flushEdits();
  window.addEventListener("note-sync", onSync);
  window.addEventListener("note-push", onPush);
  window.addEventListener("online", onSync);
  window.addEventListener("offline", onOffline);
  window.addEventListener("pagehide", leaving);
  document.addEventListener("visibilitychange", visible);
  void run(true);
  return () => {
    stopped = true;
    clearTimeout(poll);
    window.removeEventListener("note-sync", onSync);
    window.removeEventListener("note-push", onPush);
    window.removeEventListener("online", onSync);
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("pagehide", leaving);
    document.removeEventListener("visibilitychange", visible);
  };
}
