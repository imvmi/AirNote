import { ImeInput } from "./ImeInput";
import { getThemePref, setThemePref, type ThemePref } from "./theme";
import {
  useEffect,
  useRef,
  useMemo,
  useState,
  useSyncExternalStore,
  Fragment,
  type FormEvent,
} from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  NotebookPen,
  Plus,
  Search,
  BookOpen,
  Star,
  Trash2,
  Tag,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  RefreshCw,
  Cloud,
  CloudOff,
  CloudUpload,
  CloudAlert,
  LogIn,
  LogOut,
  MoreHorizontal,
  History,
  Download,
  Pin,
  FileText,
  X,
  Check,
  FolderOpen,
  ArrowUpRight,
  RotateCcw,
  Image as ImageIcon,
} from "lucide-react";
import {
  db,
  createRecord,
  editRecord,
  discardIfBlank,
  discardStaleBlanks,
  getMeta,
  setMeta,
  imageBlob,
  clearLocalData,
} from "./db";
import {
  api,
  ApiError,
  loadBody,
  sync,
  emptyTrash,
  purgeNote,
  startSync,
  subscribeSync,
  syncSnapshot,
  type SyncState,
} from "./sync";
import {
  assetIds,
  textOf,
  normalized,
  isUnsavedBlank,
  needsSync,
  noteText,
  noteImageCount,
  type LocalRecord,
  type RecordItem,
} from "./types";
import { NoteEditor } from "./Editor";
import { ConflictReview } from "./ConflictReview";
import { exportNote } from "./export";
import { useEditLock } from "./useEditLock";
import { useSidebarSwipe } from "./useSidebarSwipe";
import { useSwipeBack } from "./useSwipeBack";
import { usePanelLayout, isNarrow } from "./usePanelLayout";
import { ask, confirmAction } from "./dialog";
const date = (s: string) =>
  new Date(s).toLocaleDateString("zh-CN", { month: "short", day: "numeric" });
const listDate = (s: string) => {
  const d = new Date(s);
  return d.getMonth() + 1 + "/" + d.getDate();
};
/** 列表分组标题：今年只写月份，往年带上年份。 */
const month = (s: string) => {
  if (!s) return "";
  const d = new Date(s);
  return (
    (d.getFullYear() === new Date().getFullYear()
      ? ""
      : d.getFullYear() + "年") +
    (d.getMonth() + 1) +
    "月"
  );
};
function Login({
  onSuccess,
  onClose,
  notice,
}: {
  onSuccess: () => void;
  onClose?: () => void;
  notice?: string;
}) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [configured, setConfigured] = useState(true),
    [totp, setTotp] = useState(false),
    codeRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    api("/status")
      .then((d) => {
        setConfigured(d.configured !== false);
        setTotp(!!d.totp);
      })
      .catch(() => {});
    // 上次退出时没连上服务器：补发一次，让那次的会话在服务器上也失效。
    void getMeta("pendingLogout", false).then(async (pending) => {
      if (!pending) return;
      try {
        await api("/logout", { method: "POST", body: "{}" });
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 401)) return;
      }
      await setMeta("pendingLogout", false);
    });
  }, []);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    try {
      const d = new FormData(e.currentTarget);
      await api("/login", {
        method: "POST",
        body: JSON.stringify({
          username: d.get("username"),
          password: d.get("password"),
          code: d.get("code") ?? undefined,
        }),
      });
      await setMeta("signedIn", true);
      await setMeta("pendingLogout", false);
      onSuccess();
      void sync();
    } catch (e) {
      setError(e instanceof Error ? e.message : "登录失败");
      if (e instanceof ApiError && e.data?.code === "totp_required")
        setTotp(true);
      // 验证码每 30 秒更换，出错后清空方便直接输入新的。
      if (codeRef.current) codeRef.current.value = "";
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login-page">
      <form className="login-form" onSubmit={submit}>
        {onClose && (
          <button
            type="button"
            className="close"
            aria-label="关闭登录"
            onClick={onClose}
          >
            <X />
          </button>
        )}
        <header className="login-head">
          <span className="brand-mark">
            <NotebookPen size={24} />
          </span>
          <h1>青笺</h1>
          <p>让想法，有处安放</p>
        </header>
        {notice && (
          <div className="setup-notice" role="status">
            <span>{notice}</span>
          </div>
        )}
        {!configured && (
          <div className="setup-notice" role="alert">
            <strong>尚未设置登录密码</strong>
            <span>
              请到 Cloudflare 控制台，打开此 Worker 的“设置 →
              变量和机密”，添加类型为 Secret（密钥）的{" "}
              <code>AUTH_PASSWORD</code>
              ，值为你的登录密码，保存后刷新本页。默认账号为 <code>owner</code>
              ，可添加文本变量 <code>AUTH_USERNAME</code> 修改。
            </span>
          </div>
        )}
        <label>
          账号
          <input name="username" autoComplete="username" required autoFocus />
        </label>
        <label>
          密码
          <input
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </label>
        {totp && (
          <label>
            验证码
            <input
              ref={codeRef}
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\s*(\d\s*){6}"
              maxLength={7}
              placeholder="验证器 App 中的 6 位数字"
              title="请输入 6 位数字验证码"
              required
            />
          </label>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="primary" disabled={busy || !configured}>
          {busy ? "正在登录…" : "登录"}
        </button>
      </form>
    </div>
  );
}
export default function App() {
  const records = useLiveQuery(() => db.records.toArray(), []) || [];
  const [ready, setReady] = useState(false),
    [signed, setSigned] = useState(false),
    [login, setLogin] = useState(false),
    [loginNotice, setLoginNotice] = useState("");
  const [filter, setFilter] = useState("all"),
    [query, setQuery] = useState(""),
    [serverHits, setServerHits] = useState<{
      q: string;
      ids: Set<string>;
    } | null>(null),
    [selected, setSelected] = useState<string | null>(null),
    [sidebar, setSidebar] = useState(false),
    [settings, setSettings] = useState(false),
    [theme, setTheme] = useState<ThemePref>(getThemePref),
    [history, setHistory] = useState<RecordItem[] | null>(null),
    [menu, setMenu] = useState(false),
    [saving, setSaving] = useState<"saving" | "saved" | "error">("saved"),
    [toast, setToast] = useState(""),
    [pinned, setPinned] = useState(false),
    [update, setUpdate] = useState<ServiceWorkerRegistration | null>(null);
  const [visibleCount, setVisibleCount] = useState(50);
  const [comparing, setComparing] = useState(false);
  const [purging, setPurging] = useState(false);
  useEffect(() => setVisibleCount(50), [filter, query]);
  // 本机多数笔记只有标题和摘要，联网时让服务器搜全文，结果与本机匹配合并。
  useEffect(() => {
    const q = query.trim();
    setServerHits(null);
    if (!q || !navigator.onLine) return;
    let active = true;
    const t = setTimeout(() => {
      api("/search?q=" + encodeURIComponent(q))
        .then((d) => {
          if (active) setServerHits({ q, ids: new Set(d.ids as string[]) });
        })
        .catch(() => {});
    }, 300);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [query]);
  const editable = useEditLock(selected);
  useSidebarSwipe(sidebar, setSidebar);
  useSwipeBack(!!selected && !sidebar, () => setSelected(null));
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu]);
  const { navCollapsed, setNavCollapsed, listCollapsed, setListCollapsed } =
    usePanelLayout();
  const listOpener = (
    <button
      className="icon subtle panel-open"
      aria-label="展开笔记列表"
      title="展开笔记列表（Ctrl/⌘ + Shift + \）"
      onClick={() => setListCollapsed(false)}
    >
      <PanelLeftOpen size={19} />
    </button>
  );
  const status = useSyncExternalStore(subscribeSync, syncSnapshot);
  const syncMessage =
    status.phase === "idle" && records.some(needsSync)
      ? "本机修改待同步"
      : status.message;
  const pendingCount = records.filter(needsSync).length;
  const brandSync = (
    <SyncIndicator
      compact
      status={status}
      message={syncMessage}
      pending={pendingCount}
      onClick={() => (status.phase === "auth" ? setLogin(true) : void sync())}
    />
  );
  const syncIndicator = (
    <SyncIndicator
      status={status}
      message={syncMessage}
      pending={pendingCount}
      onClick={() => (status.phase === "auth" ? setLogin(true) : void sync())}
    />
  );
  const notify = (s: string) => setToast(s);
  useEffect(() => {
    void getMeta("signedIn", false).then((s) => {
      setSigned(s);
      setReady(true);
    });
    const f = (e: Event) => setUpdate((e as CustomEvent).detail);
    const expired = (e: Event) => {
      const kept = (e as CustomEvent<number>).detail;
      setLoginNotice(
        "登录已失效，本机缓存的笔记和图片已清除。" +
          (kept
            ? `另有 ${kept} 条未同步的修改已保留，登录后会自动上传。`
            : "登录后会重新同步。"),
      );
      setSigned(false);
      setLogin(false);
      setSettings(false);
      setSelected(null);
    };
    window.addEventListener("sw-update", f);
    window.addEventListener("session-expired", expired);
    return () => {
      window.removeEventListener("sw-update", f);
      window.removeEventListener("session-expired", expired);
    };
  }, []);
  useEffect(() => {
    if (!signed) return;
    void discardStaleBlanks();
    return startSync();
  }, [signed]);
  // 离开一篇什么都没写的新笔记时把它丢掉，不留空白笔记。
  const previous = useRef(selected);
  useEffect(() => {
    const prev = previous.current;
    previous.current = selected;
    if (prev && prev !== selected) void discardIfBlank(prev);
  }, [selected]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 6000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    let active = true;
    setMenu(false);
    setComparing(false);
    setHistory(null);
    setPinned(false);
    void getMeta("pin:" + selected, false).then((p) => {
      if (active) setPinned(p);
    });
    return () => {
      active = false;
    };
  }, [selected]);
  const notes = records.filter((r) => r.kind === "note");
  const notebooks = records.filter(
    (r) => r.kind === "notebook" && !r.deleted_at,
  );
  const tags = records.filter((r) => r.kind === "tag" && !r.deleted_at);
  const cachedAssets =
    useLiveQuery(() => db.assets.toCollection().primaryKeys(), []) || [];
  const active = notes.filter((r) => !r.deleted_at);
  const trashCount = notes.length - active.length;
  const note = notes.find((r) => r.id === selected);
  // 打开正文还没下载的笔记（或它的冲突原文）时自动下载。
  const [bodyError, setBodyError] = useState("");
  const conflictOriginal = note?.data.conflictOf
    ? notes.find((n) => n.id === note.data.conflictOf)
    : undefined;
  const missing = [note, conflictOriginal]
    .filter((r): r is LocalRecord => !!r?.partial)
    .map((r) => r.id)
    .join(",");
  useEffect(() => {
    setBodyError("");
    if (!missing) return;
    if (!navigator.onLine) {
      setBodyError("这篇笔记的正文还没下载到本机，联网后打开即可查看。");
      return;
    }
    let active = true;
    Promise.all(missing.split(",").map(loadBody)).catch((e) => {
      if (active)
        setBodyError(
          "正文下载失败：" + (e instanceof Error ? e.message : String(e)),
        );
    });
    return () => {
      active = false;
    };
  }, [missing, status.phase]);
  const saveMessage =
    saving === "saving"
      ? "保存中…"
      : saving === "error"
        ? "本机保存失败"
        : note?.error
          ? "同步失败"
          : note && isUnsavedBlank(note)
            ? "空白笔记不会保存"
            : note?.dirty
              ? "已保存到本机，待同步"
              : "";
  const offlineReady =
    pinned &&
    !!note &&
    !note.partial &&
    assetIds(note.data.body).every((id) => cachedAssets.includes(id));
  const filtered = useMemo(
    () =>
      notes
        .filter((n) => {
          if (filter === "trash" ? !n.deleted_at : !!n.deleted_at) return false;
          if (filter === "favorite" && !n.data.favorite) return false;
          if (
            filter.startsWith("book:") &&
            (n.data.notebookId || "inbox") !== filter.slice(5)
          )
            return false;
          if (
            filter.startsWith("tag:") &&
            !n.data.tags?.includes(filter.slice(4))
          )
            return false;
          return (
            !query ||
            normalized(n.data.title + " " + noteText(n)).includes(
              normalized(query),
            ) ||
            !!serverHits?.ids.has(n.id)
          );
        })
        .sort((a, b) => {
          const aMatch =
              query && normalized(a.data.title).includes(normalized(query)),
            bMatch =
              query && normalized(b.data.title).includes(normalized(query));
          return (
            Number(bMatch) - Number(aMatch) ||
            b.updated_at.localeCompare(a.updated_at)
          );
        }),
    [records, filter, query, serverHits],
  );
  const title =
    filter === "all"
      ? "所有笔记"
      : filter === "favorite"
        ? "收藏"
        : filter === "trash"
          ? "回收站"
          : filter === "book:inbox"
            ? "默认"
            : records.find((r) => r.id === filter.split(":")[1])?.data.title ||
              "笔记";
  const chooseFilter = (f: string) => {
    setFilter(f);
    setSidebar(false);
    setSelected(null);
    // 笔记列表被折叠时，切换笔记本/标签等应直接看到对应笔记，所以自动展开
    setListCollapsed(false);
  };
  async function newNote() {
    try {
      const id = await createRecord("note", {
        notebookId: filter.startsWith("book:") ? filter.slice(5) : "inbox",
        tags: filter.startsWith("tag:") ? [filter.slice(4)] : [],
      });
      setSelected(id);
      if (filter === "trash") setFilter("all");
      setSidebar(false);
    } catch (e) {
      notify("创建失败：" + String(e));
    }
  }
  async function category(kind: "notebook" | "tag") {
    const name = await ask(kind === "notebook" ? "新笔记本名称" : "新标签名称");
    if (name?.trim()) {
      try {
        const id = await createRecord(kind, { title: name.trim() });
        chooseFilter((kind === "notebook" ? "book:" : "tag:") + id);
      } catch (e) {
        notify(String(e));
      }
    }
  }
  async function manageCategory(r: LocalRecord) {
    const name = await ask("修改名称，留空可删除", r.data.title);
    if (name === null) return;
    try {
      if (!name.trim()) {
        if (!(await confirmAction("删除该分类？笔记内容会保留。"))) return;
        if (r.kind === "notebook") {
          for (const n of notes.filter((n) => n.data.notebookId === r.id))
            await editRecord(n.id, { notebookId: "inbox" });
        } else {
          for (const n of notes.filter((n) => n.data.tags?.includes(r.id)))
            await editRecord(n.id, {
              tags: n.data.tags!.filter((t) => t !== r.id),
            });
        }
        await editRecord(r.id, {}, true);
        chooseFilter("all");
      } else await editRecord(r.id, { title: name.trim() });
    } catch (e) {
      notify(String(e));
    }
  }
  async function action(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (e) {
      notify(e instanceof Error ? e.message : "操作失败");
    }
  }
  async function purgeOne(id: string) {
    if (
      !(await confirmAction(
        "彻底删除这篇笔记？删除后无法恢复，所有设备上都会一起删除。",
      ))
    )
      return;
    setPurging(true);
    try {
      const n = await purgeNote(id);
      if (n) {
        setSelected(null);
        notify("已彻底删除这篇笔记");
      } else notify("这篇笔记已不在回收站中，未删除");
    } catch (e) {
      notify("删除失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setPurging(false);
    }
  }
  async function pin() {
    if (!note) return;
    notify("正在保存正文和图片…");
    await action(async () => {
      if (note.partial) await loadBody(note.id);
      const full = await db.records.get(note.id);
      if (!full || full.partial) throw Error("正文还没下载完成，请稍后重试");
      for (const id of assetIds(full.data.body)) await imageBlob(id);
      await setMeta("pin:" + note.id, true);
      setPinned(true);
      notify("本篇正文和图片已可离线使用");
    });
  }
  async function loadHistory() {
    if (!note) return;
    await action(async () => {
      const d = await api("/history/" + note.id);
      setHistory(d.revisions);
      setMenu(false);
    });
  }
  async function logout() {
    const dirty = records.filter(needsSync).length;
    if (
      dirty &&
      !(await confirmAction(
        `还有 ${dirty} 条修改未同步。退出后会清除本机其余笔记和图片，只保留这些修改，下次登录后自动上传。确定退出？`,
      ))
    )
      return;
    let pendingLogout = false;
    try {
      await api("/logout", { method: "POST", body: "{}" });
    } catch (e) {
      // 会话本来就已失效时不用补发；断网时下次打开登录页再补发。
      pendingLogout = !(e instanceof ApiError && e.status === 401);
    }
    const kept = await clearLocalData();
    await setMeta("signedIn", false);
    if (pendingLogout) await setMeta("pendingLogout", true);
    setLoginNotice(
      "已退出，本机缓存的笔记和图片已清除。" +
        (kept ? `${kept} 条未同步的修改已保留，登录后会自动上传。` : ""),
    );
    setSigned(false);
    setSettings(false);
    setSelected(null);
  }
  if (!ready) return <div className="loading">正在打开青笺…</div>;
  if (!signed)
    return (
      <Login
        notice={loginNotice}
        onSuccess={() => {
          setLoginNotice("");
          setSigned(true);
        }}
      />
    );
  return (
    <div
      className={
        "app " +
        (selected ? "has-selection" : "") +
        (sidebar ? " sidebar-open" : "") +
        (navCollapsed ? " nav-collapsed" : "") +
        (listCollapsed ? " list-collapsed" : "")
      }
    >
      <div
        className="sidebar-scrim"
        aria-hidden="true"
        onClick={() => setSidebar(false)}
      />
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">
            <NotebookPen size={23} />
          </span>
          <strong>青笺</strong>
          <span className="brand-sync">{brandSync}</span>
          <button
            className="icon subtle panel-close"
            aria-label="收起导航栏"
            title="收起导航栏（Ctrl/⌘ + \）"
            onClick={() =>
              isNarrow() ? setSidebar(false) : setNavCollapsed(true)
            }
          >
            <PanelLeftClose size={18} />
          </button>
        </div>
        <nav>
          <button
            className={filter === "all" ? "nav-item active" : "nav-item"}
            onClick={() => chooseFilter("all")}
          >
            <FileText size={18} />
            所有笔记<span className="count">{active.length}</span>
          </button>
          <button
            className={filter === "favorite" ? "nav-item active" : "nav-item"}
            onClick={() => chooseFilter("favorite")}
          >
            <Star size={18} />
            收藏
            <span className="count">
              {active.filter((n) => n.data.favorite).length || ""}
            </span>
          </button>
        </nav>
        <div className="section-label">
          笔记本
          <button
            aria-label="新建笔记本"
            onClick={() => void category("notebook")}
          >
            <Plus size={16} />
          </button>
        </div>
        <nav className="book-nav">
          <button
            className={filter === "book:inbox" ? "nav-item active" : "nav-item"}
            onClick={() => chooseFilter("book:inbox")}
          >
            <BookOpen size={17} />
            默认
            <span className="count">
              {active.filter(
                (n) => !n.data.notebookId || n.data.notebookId === "inbox",
              ).length || ""}
            </span>
          </button>
          {notebooks.map((b) => (
            <div className="category-row" key={b.id}>
              <button
                className={
                  filter === "book:" + b.id ? "nav-item active" : "nav-item"
                }
                onClick={() => chooseFilter("book:" + b.id)}
              >
                <BookOpen size={17} />
                <span className="category-name">{b.data.title}</span>
                <span className="count">
                  {active.filter((n) => n.data.notebookId === b.id).length ||
                    ""}
                </span>
              </button>
              <button
                className="category-edit"
                aria-label={"管理笔记本 " + b.data.title}
                onClick={() => void manageCategory(b)}
              >
                <MoreHorizontal size={14} />
              </button>
            </div>
          ))}
        </nav>
        <div className="section-label">
          标签
          <button aria-label="新建标签" onClick={() => void category("tag")}>
            <Plus size={16} />
          </button>
        </div>
        <nav className="tags-nav">
          {tags.map((t) => (
            <div className="category-row" key={t.id}>
              <button
                className={
                  filter === "tag:" + t.id ? "nav-item active" : "nav-item"
                }
                onClick={() => chooseFilter("tag:" + t.id)}
              >
                <Tag size={15} />
                <span className="category-name">{t.data.title}</span>
              </button>
              <button
                className="category-edit"
                aria-label={"管理标签 " + t.data.title}
                onClick={() => void manageCategory(t)}
              >
                <MoreHorizontal size={14} />
              </button>
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <button
            className={filter === "trash" ? "nav-item active" : "nav-item"}
            onClick={() => chooseFilter("trash")}
          >
            <Trash2 size={17} />
            回收站<span className="count">{trashCount || ""}</span>
          </button>
          <button className="nav-item" onClick={() => setSettings(true)}>
            <Settings size={17} />
            设置
          </button>
        </div>
      </aside>
      <section className="note-list">
        <div className="list-heading">
          <button
            className="icon mobile-only"
            aria-label="打开导航"
            onClick={() => setSidebar(true)}
          >
            <Menu size={21} />
          </button>
          <button
            className="icon subtle panel-open nav-open"
            aria-label="展开导航栏"
            title="展开导航栏（Ctrl/⌘ + \）"
            onClick={() => setNavCollapsed(false)}
          >
            <PanelLeftOpen size={19} />
          </button>
          <div className="list-title">
            <h1>{title}</h1>
            <span className="list-sync">{syncIndicator}</span>
          </div>
          <button
            className="icon"
            aria-label="新建笔记"
            title="新建笔记"
            onClick={() => void newNote()}
          >
            <Plus size={20} />
          </button>
          <button
            className="icon subtle panel-close desktop-only"
            aria-label="收起笔记列表"
            title="收起笔记列表（Ctrl/⌘ + Shift + \）"
            onClick={() => setListCollapsed(true)}
          >
            <PanelLeftClose size={18} />
          </button>
        </div>
        <div className="search">
          <Search size={17} />
          <input
            aria-label="搜索笔记"
            placeholder="搜索笔记…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button aria-label="清除搜索" onClick={() => setQuery("")}>
              <X size={14} />
            </button>
          )}
        </div>
        {query && !serverHits && !navigator.onLine && (
          <p className="search-hint">离线时只搜索标题、摘要和已下载的正文</p>
        )}
        {filter === "trash" && (
          <div className="trash-notice">
            <p>清空后无法恢复</p>
            <button
              disabled={!trashCount || purging}
              onClick={async () => {
                if (
                  !(await confirmAction(
                    `彻底删除回收站中的 ${trashCount} 篇笔记？删除后无法恢复，所有设备上都会一起删除。`,
                  ))
                )
                  return;
                setPurging(true);
                try {
                  const n = await emptyTrash();
                  setSelected(null);
                  notify(`已彻底删除 ${n} 篇笔记`);
                } catch (e) {
                  notify(
                    "清空失败：" + (e instanceof Error ? e.message : String(e)),
                  );
                } finally {
                  setPurging(false);
                }
              }}
            >
              <Trash2 size={14} />
              {purging ? "正在清空…" : "清空"}
            </button>
          </div>
        )}
        <div className="cards">
          {filtered.slice(0, visibleCount).map((n, i, shown) => {
            const m = query ? "" : month(n.updated_at),
              header = m && m !== month(shown[i - 1]?.updated_at ?? "");
            return (
              <Fragment key={n.id}>
                {header && <div className="month-label">{m}</div>}
                <button
                  className={
                    "note-row " + (selected === n.id ? "selected" : "")
                  }
                  onClick={() => setSelected(n.id)}
                >
                  <div className="row-title">
                    <strong>{n.data.title || "未命名笔记"}</strong>
                    {n.data.favorite && <Star size={12} fill="currentColor" />}
                    {n.data.conflictOf ? (
                      <span className="conflict-label">冲突副本</span>
                    ) : needsSync(n) ? (
                      <span className={n.error ? "error-text" : "pending"}>
                        {n.error ? "同步失败" : "待同步"}
                      </span>
                    ) : (
                      noteImageCount(n) > 0 && (
                        <ImageIcon size={12} aria-label="含图片" />
                      )
                    )}
                    <time>{listDate(n.updated_at)}</time>
                  </div>
                  <p>{noteText(n).replace(/\s+/g, " ").trim() || "无内容"}</p>
                </button>
              </Fragment>
            );
          })}
          {filtered.length > visibleCount && (
            <button
              className="load-more"
              onClick={() => setVisibleCount((n) => n + 50)}
            >
              加载更多（还有 {filtered.length - visibleCount} 篇）
            </button>
          )}
          {!filtered.length && (
            <div className="list-empty">
              <FolderOpen size={28} />
              <p>{query ? "没有匹配的笔记" : "暂无笔记"}</p>
            </div>
          )}
        </div>
      </section>
      <main className="workspace">
        {note ? (
          <>
            <header className="note-topbar">
              {listOpener}
              <span className="collapsed-sync">{syncIndicator}</span>
              <div className="note-actions">
                {saveMessage && (
                  <span className="save-label">{saveMessage}</span>
                )}
                <button
                  disabled={!editable || !!note.deleted_at}
                  className={"icon " + (note.data.favorite ? "favorite" : "")}
                  aria-label={note.data.favorite ? "取消收藏" : "收藏笔记"}
                  onClick={() =>
                    void action(() =>
                      editRecord(note.id, { favorite: !note.data.favorite }),
                    )
                  }
                >
                  <Star
                    size={18}
                    fill={note.data.favorite ? "currentColor" : "none"}
                  />
                </button>
                <button
                  className="icon"
                  aria-label="笔记菜单"
                  onClick={() => setMenu(!menu)}
                >
                  <MoreHorizontal size={21} />
                </button>
              </div>
              {menu && (
                // 透明遮罩：点菜单外任意位置（包括 iPhone 上不可点击的空白处）都能关闭菜单，
                // 而且这一下不会误触到底下的正文或按钮。
                <button
                  className="menu-backdrop"
                  aria-label="关闭菜单"
                  tabIndex={-1}
                  onClick={() => setMenu(false)}
                />
              )}
              {menu && (
                <div className="dropdown">
                  <button onClick={() => void loadHistory()}>
                    <History size={16} />
                    历史版本
                  </button>
                  <button
                    onClick={() => {
                      setMenu(false);
                      void pin();
                    }}
                  >
                    <Pin size={16} />
                    {offlineReady ? "重新缓存离线图片" : "设为离线可用"}
                  </button>
                  <button
                    onClick={() => void action(() => exportNote(note, "html"))}
                  >
                    <Download size={16} />
                    导出 HTML（含图片）
                  </button>
                  <button
                    onClick={() => {
                      notify(
                        "Markdown 的图片链接需登录本站，完整图片请导出 HTML",
                      );
                      void action(() => exportNote(note, "md"));
                    }}
                  >
                    <Download size={16} />
                    导出 Markdown
                  </button>
                  <button
                    onClick={() => void action(() => exportNote(note, "json"))}
                  >
                    <Download size={16} />
                    导出当前草稿 JSON
                  </button>
                  {note.deleted_at ? (
                    <>
                      <button
                        disabled={!editable}
                        onClick={() => {
                          setMenu(false);
                          void action(() => editRecord(note.id, {}, false));
                        }}
                      >
                        <RotateCcw size={16} />
                        恢复笔记
                      </button>
                      <button
                        disabled={!editable || purging}
                        className="danger"
                        onClick={() => {
                          setMenu(false);
                          void purgeOne(note.id);
                        }}
                      >
                        <Trash2 size={16} />
                        彻底删除
                      </button>
                    </>
                  ) : (
                    <button
                      disabled={!editable}
                      className="danger"
                      onClick={async () => {
                        if (await confirmAction("将笔记移入回收站？"))
                          void action(() => editRecord(note.id, {}, true));
                        setMenu(false);
                      }}
                    >
                      <Trash2 size={16} />
                      移入回收站
                    </button>
                  )}
                </div>
              )}
            </header>
            {note.deleted_at ? (
              <div className="trash-banner">
                <Trash2 size={17} />
                <span>已在回收站</span>
                <button
                  disabled={!editable}
                  onClick={() =>
                    void action(() => editRecord(note.id, {}, false))
                  }
                >
                  恢复
                </button>
                <button
                  className="danger"
                  disabled={!editable || purging}
                  onClick={() => void purgeOne(note.id)}
                >
                  彻底删除
                </button>
              </div>
            ) : null}
            <div className="document-scroll">
              <div className="document">
                <div className="doc-meta">
                  <span>{date(note.updated_at)}</span>
                  {offlineReady && (
                    <span>
                      <Pin size={12} />
                      离线可用
                    </span>
                  )}
                  {note.data.conflictOf && (
                    <span className="conflict-label">
                      冲突副本 · 原内容已保留
                      <button
                        onClick={() => setSelected(note.data.conflictOf!)}
                      >
                        查看原笔记
                      </button>
                    </span>
                  )}
                  {note.data.conflictOf && !note.deleted_at && (
                    <button
                      className="compare-button"
                      onClick={() => setComparing(true)}
                    >
                      比较并处理冲突
                    </button>
                  )}
                </div>
                <ImeInput
                  key={"title:" + note.id}
                  className="note-title"
                  aria-label="笔记标题"
                  placeholder="未命名笔记"
                  value={note.data.title}
                  disabled={!!note.deleted_at || !editable}
                  maxLength={300}
                  onCommit={(title) =>
                    void action(() => editRecord(note.id, { title }))
                  }
                />
                <div className="note-properties">
                  <select
                    disabled={!editable || !!note.deleted_at}
                    aria-label="所属笔记本"
                    value={note.data.notebookId || "inbox"}
                    onChange={(e) =>
                      void action(() =>
                        editRecord(note.id, { notebookId: e.target.value }),
                      )
                    }
                  >
                    <option value="inbox">默认</option>
                    {notebooks.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.data.title}
                      </option>
                    ))}
                  </select>
                  {note.data.tags?.map((id) => {
                    const t = tags.find((t) => t.id === id);
                    return t ? (
                      <button
                        className="tag-chip"
                        disabled={!editable || !!note.deleted_at}
                        key={id}
                        title="移除标签"
                        onClick={() =>
                          void action(() =>
                            editRecord(note.id, {
                              tags: note.data.tags!.filter((t) => t !== id),
                            }),
                          )
                        }
                      >
                        # {t.data.title}
                        <X size={11} />
                      </button>
                    ) : null;
                  })}
                  <select
                    disabled={!editable || !!note.deleted_at}
                    aria-label="添加标签"
                    value=""
                    onChange={(e) => {
                      if (e.target.value)
                        void action(() =>
                          editRecord(note.id, {
                            tags: [...(note.data.tags || []), e.target.value],
                          }),
                        );
                    }}
                  >
                    <option value="">＋ 添加标签</option>
                    {tags
                      .filter((t) => !note.data.tags?.includes(t.id))
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.data.title}
                        </option>
                      ))}
                  </select>
                </div>
                {note.partial ? (
                  <div className="body-pending">
                    {bodyError || "正在下载正文…"}
                  </div>
                ) : !editable ? (
                  <div className="edit-lock">
                    <p>这篇笔记正在另一个标签页中编辑。</p>
                    <p>关闭那里的笔记后，此处会自动允许编辑。</p>
                    <div className="deleted-content">
                      {textOf(note.data.body)}
                    </div>
                  </div>
                ) : note.deleted_at ? (
                  <div className="deleted-content">
                    {textOf(note.data.body)}
                  </div>
                ) : (
                  <NoteEditor
                    key={"body:" + note.id}
                    note={note}
                    onError={notify}
                    onSaving={setSaving}
                    onConflict={setSelected}
                  />
                )}
              </div>
            </div>
            <footer className="document-footer">
              <span>
                {note.partial
                  ? "正文未下载"
                  : textOf(note.data.body)
                      .replace(/\s/g, "")
                      .length.toLocaleString() + " 字"}
                {noteImageCount(note) > 0 &&
                  ` · ${noteImageCount(note)} 张图片`}
              </span>
            </footer>
          </>
        ) : (
          <div className="workspace-empty">
            <div className="workspace-empty-bar">
              {listOpener}
              <span className="collapsed-sync">{syncIndicator}</span>
            </div>
            <NotebookPen size={36} strokeWidth={1.2} />
            <p>选择或新建一篇笔记</p>
            {listCollapsed && (
              <button className="primary" onClick={() => void newNote()}>
                <Plus size={17} />
                新建笔记
              </button>
            )}
          </div>
        )}
      </main>
      {comparing && note?.data.conflictOf && (
        <ConflictReview
          copy={note}
          original={notes.find((n) => n.id === note.data.conflictOf)}
          canEdit={editable && saving === "saved"}
          onClose={() => setComparing(false)}
          onResolved={(id) => {
            setComparing(false);
            setSelected(id);
            notify("冲突已处理，等待同步。副本保留在回收站。");
          }}
          onError={notify}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
          <button aria-label="关闭提示" onClick={() => setToast("")}>
            <X size={16} />
          </button>
        </div>
      )}
      {login && (
        <div className="modal-overlay">
          <Login
            onSuccess={() => setLogin(false)}
            onClose={() => setLogin(false)}
          />
        </div>
      )}
      {history && note && (
        <div className="modal-overlay">
          <section
            className="modal history-modal"
            role="dialog"
            aria-label="历史版本"
          >
            <header>
              <h2>历史版本</h2>
              <button
                aria-label="关闭历史版本"
                onClick={() => setHistory(null)}
              >
                <X />
              </button>
            </header>
            <p>恢复会创建一个新版本，当前内容仍保留在历史中。</p>
            <div className="history-list">
              {history.length ? (
                history.map((h) => (
                  <article key={h.version}>
                    <div>
                      <strong>版本 {h.version}</strong>
                      <time>
                        {new Date(h.updated_at).toLocaleString("zh-CN")}
                      </time>
                    </div>
                    <h3>{h.data.title || "未命名笔记"}</h3>
                    <p>{textOf(h.data.body).slice(0, 250) || "空白笔记"}</p>
                    <button
                      disabled={!editable}
                      onClick={async () => {
                        if (await confirmAction("恢复到此版本？"))
                          void action(async () => {
                            await editRecord(note.id, h.data, false);
                            setHistory(null);
                            notify("已恢复，等待同步");
                          });
                      }}
                    >
                      恢复此版本
                    </button>
                  </article>
                ))
              ) : (
                <p>同步后即可查看历史版本。</p>
              )}
            </div>
          </section>
        </div>
      )}
      {settings && (
        <div className="modal-overlay">
          <section className="modal" role="dialog" aria-label="设置">
            <header>
              <h2>设置</h2>
              <button aria-label="关闭设置" onClick={() => setSettings(false)}>
                <X />
              </button>
            </header>
            <div className="settings-row">
              <div>
                <strong>外观</strong>
                <p>跟随系统时随设备的深浅色自动切换</p>
              </div>
              <div className="segmented" role="radiogroup" aria-label="外观">
                {(
                  [
                    ["system", "跟随系统"],
                    ["light", "日间"],
                    ["dark", "夜间"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    role="radio"
                    aria-checked={theme === value}
                    className={theme === value ? "active" : ""}
                    onClick={() => {
                      setThemePref(value);
                      setTheme(value);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="settings-row">
              <div>
                <strong>本机存储</strong>
                <p>
                  打开过的正文和查看过的图片会缓存在本机；退出登录或登录失效时清除
                </p>
              </div>
              <button
                onClick={() =>
                  void action(async () => {
                    const estimate = await navigator.storage.estimate();
                    const persistent = await navigator.storage.persist();
                    notify(
                      `本机占用 ${((estimate.usage || 0) / 1048576).toFixed(1)} MB · ${persistent ? "已获持久存储权限" : "浏览器未授予持久存储权限"}`,
                    );
                  })
                }
              >
                查看与保留
              </button>
            </div>
            <div className="settings-row">
              <div>
                <strong>同步</strong>
                <p>{syncMessage}</p>
              </div>
              <button onClick={() => void sync()}>立即同步</button>
            </div>
            <div className="settings-row">
              <div>
                <strong>图片用量</strong>
                <p>私有存储，登录后可访问</p>
              </div>
              <button
                onClick={() =>
                  void action(async () => {
                    const d = await api("/usage");
                    notify(
                      `${d.images.count} 张图片 · ${(d.images.bytes / 1048576).toFixed(1)} MB`,
                    );
                  })
                }
              >
                查看
              </button>
            </div>
            <button className="logout" onClick={() => void logout()}>
              <LogOut size={16} />
              退出登录
            </button>
          </section>
        </div>
      )}
      {update && (
        <div className="update-banner">
          <span>新版本已就绪，保存完成后可刷新</span>
          <button
            onClick={() => {
              if (saving !== "saved") {
                notify(
                  saving === "error"
                    ? "本机保存失败，请先复制正文保留"
                    : "请等待本机保存完成",
                );
                return;
              }
              update.waiting?.postMessage({ type: "SKIP_WAITING" });
            }}
          >
            刷新更新
          </button>
          <button aria-label="稍后更新" onClick={() => setUpdate(null)}>
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

function syncTime(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso),
    now = new Date();
  const hm = d.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
  return d.toDateString() === now.toDateString()
    ? hm
    : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** 同步状态（「青笺」旁，导航栏看不到时退到列表标题旁或编辑器顶栏）：图标区分状态，异常时带简短文字，悬停看详情，点击立即同步。 */
function SyncIndicator({
  status,
  message,
  pending,
  onClick,
  compact,
}: {
  /** 只显示图标（待同步时带篇数），文字放进悬停提示，用于「青笺」旁的窄位置。 */
  compact?: boolean;
  status: SyncState;
  message: string;
  pending: number;
  onClick: () => void;
}) {
  const last = syncTime(status.lastSync);
  const phase = status.phase;
  const kind = phase === "idle" ? (pending ? "pending" : "synced") : phase;
  const icon =
    kind === "syncing" ? (
      <RefreshCw size={14} className="spinning" />
    ) : kind === "offline" ? (
      <CloudOff size={15} />
    ) : kind === "auth" ? (
      <LogIn size={14} />
    ) : kind === "error" ? (
      <CloudAlert size={15} />
    ) : kind === "pending" ? (
      <CloudUpload size={15} />
    ) : (
      <Cloud size={15} />
    );
  const base =
    kind === "pending"
      ? String(pending)
      : kind === "offline"
        ? "离线"
        : kind === "auth"
          ? "需登录"
          : kind === "error"
            ? "同步失败"
            : "";
  // 离线或出错时，顺带显示有几篇还没传上去。
  const label = compact
    ? kind === "pending"
      ? base
      : ""
    : base && kind !== "pending" && pending
      ? `${base} · ${pending}`
      : base;
  const detail = [
    kind === "pending" ? `${pending} 篇笔记的修改待同步` : message,
    pending && kind !== "pending" ? `${pending} 篇待同步` : "",
    last ? `上次同步 ${last}` : "",
    kind === "auth" ? "点击登录" : kind === "syncing" ? "" : "点击立即同步",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <button
      className={"sync-indicator " + kind}
      title={detail}
      aria-label={detail.replace(/\n/g, "，")}
      onClick={onClick}
    >
      {icon}
      {label && <span>{label}</span>}
    </button>
  );
}
