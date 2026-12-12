import { validateData, uuid, assetIds } from "./validation";
import { ensureSchema } from "./schema";
import { base32, verify } from "./totp";
import { textOf, type RecordItem, type Kind } from "../src/types";
interface Env {
  DB: D1Database;
  IMAGES: R2Bucket;
  ASSETS: Fetcher;
  AUTH_USERNAME: string;
  AUTH_PASSWORD?: string;
  /** 设置后登录需要验证器 App 生成的 6 位验证码（Base32 密钥）。 */
  TOTP_SECRET?: string;
  AUTH_VERSION: string;
}
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
const sha = async (s: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    ),
  )
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
async function equal(a: string, b: string) {
  const x = await sha(a),
    y = await sha(b);
  let v = 0;
  for (let i = 0; i < x.length; i++) v |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return v === 0;
}
const cookieName = (req: Request) =>
  new URL(req.url).protocol === "https:"
    ? "__Host-note-session"
    : "note-session";
const cookie = (req: Request, value: string, age: number) =>
  `${cookieName(req)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${new URL(req.url).protocol === "https:" ? "; Secure" : ""}`;
function token(req: Request) {
  return (
    (req.headers.get("Cookie") || "")
      .split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith(cookieName(req) + "="))
      ?.split("=")[1] || ""
  );
}
/** 同步列表用的笔记：去掉正文和全文，只留摘要和图片数。 */
function liteRecord(r: RecordItem): RecordItem {
  const { body, plain, ...rest } = r.data;
  if (rest.purged) return r;
  return {
    ...r,
    data: {
      ...rest,
      summary: (plain ?? textOf(body))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120),
      imageCount: assetIds(body).length,
    },
  };
}
const decode = (r: any): RecordItem => ({
  ...r,
  data: typeof r.data === "string" ? JSON.parse(r.data) : r.data,
});
async function body(req: Request, max = 1100000) {
  if (Number(req.headers.get("Content-Length")) > max) {
    await req.body?.cancel();
    throw Error("请求内容过大");
  }
  const reader = req.body?.getReader();
  if (!reader) throw Error("请求内容无效");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw Error("请求内容过大");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw Error("请求内容无效");
  }
}
async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url),
    path = url.pathname,
    method = req.method;
  if (!path.startsWith("/api/")) return env.ASSETS.fetch(req);
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    if (req.headers.get("Origin") !== url.origin)
      return json({ error: "请求来源无效" }, 403);
  }
  if (path === "/api/status" && method === "GET")
    return json({ configured: !!env.AUTH_PASSWORD, totp: !!env.TOTP_SECRET });
  if (path === "/api/login" && method === "POST") {
    if (!env.AUTH_PASSWORD)
      return json(
        {
          error:
            "尚未设置登录密码：请在 Cloudflare Workers 的“设置 → 变量和机密”中添加 Secret AUTH_PASSWORD",
        },
        503,
      );
    const totpKey = env.TOTP_SECRET ? base32(env.TOTP_SECRET) : null;
    if (env.TOTP_SECRET && !totpKey)
      return json(
        {
          error:
            "TOTP_SECRET 格式无效：应为至少 16 位的 Base32 密钥（A–Z、2–7），请重新设置",
        },
        503,
      );
    const ip = req.headers.get("CF-Connecting-IP") || "local";
    const now = Date.now();
    const key = await sha(ip);
    const attempt = await env.DB.prepare(
      "SELECT count,expires_at FROM login_attempts WHERE key=?",
    )
      .bind(key)
      .first<{ count: number; expires_at: number }>();
    if (attempt && attempt.expires_at > now && attempt.count >= 10)
      return json({ error: "尝试过于频繁，请 15 分钟后重试" }, 429);
    await env.DB.prepare(
      "INSERT INTO login_attempts(key,count,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN expires_at<? THEN 1 ELSE count+1 END,expires_at=CASE WHEN expires_at<? THEN excluded.expires_at ELSE expires_at END",
    )
      .bind(key, now + 900000, now, now)
      .run();
    const d = await body(req, 4096);
    const code = typeof d.code === "string" ? d.code.replace(/\s/g, "") : "";
    // 先于密码检查，避免旧客户端没带验证码时泄露“密码是否正确”。
    if (totpKey && !code)
      return json({ error: "请输入验证码", code: "totp_required" }, 401);
    if (
      typeof d.username !== "string" ||
      typeof d.password !== "string" ||
      !(await equal(d.username, env.AUTH_USERNAME)) ||
      !(await equal(d.password, env.AUTH_PASSWORD))
    )
      return json(
        { error: totpKey ? "账号、密码或验证码不正确" : "账号或密码不正确" },
        401,
      );
    if (totpKey) {
      // 密码正确后才校验验证码；另设一个不分 IP 的失败计数，防止换 IP 猜验证码。
      const global = await env.DB.prepare(
        "SELECT count,expires_at FROM login_attempts WHERE key='totp'",
      ).first<{ count: number; expires_at: number }>();
      if (global && global.expires_at > now && global.count >= 20)
        return json({ error: "验证码错误次数过多，请 15 分钟后重试" }, 429);
      const step = await verify(totpKey, code, now);
      if (step === null) {
        await env.DB.prepare(
          "INSERT INTO login_attempts(key,count,expires_at) VALUES('totp',1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN expires_at<? THEN 1 ELSE count+1 END,expires_at=CASE WHEN expires_at<? THEN excluded.expires_at ELSE expires_at END",
        )
          .bind(now + 900000, now, now)
          .run();
        return json({ error: "账号、密码或验证码不正确" }, 401);
      }
      // 只接受比上次用过的更新的时间步：同一个验证码（或更早的）不能再次登录。
      const used = await env.DB.prepare(
        "INSERT INTO auth_state(key,value) VALUES('totp_step',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE excluded.value>auth_state.value",
      )
        .bind(step)
        .run();
      if (!used.meta.changes)
        return json({ error: "该验证码已使用，请等待下一个验证码" }, 401);
    }
    const value = crypto.randomUUID() + crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO sessions VALUES(?,?,?)").bind(
        await sha(value),
        now + 30 * 86400000,
        env.AUTH_VERSION,
      ),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at<?").bind(now),
      env.DB.prepare(
        "DELETE FROM login_attempts WHERE key=? OR key='totp' OR expires_at<?",
      ).bind(key, now),
    ]);
    const res = json({ ok: true, username: env.AUTH_USERNAME });
    res.headers.set("Set-Cookie", cookie(req, value, 30 * 86400));
    return res;
  }
  const session = token(req);
  const sessionHash = session ? await sha(session) : "";
  const allowed =
    sessionHash &&
    (await env.DB.prepare(
      "SELECT token FROM sessions WHERE token=? AND expires_at>? AND auth_version=?",
    )
      .bind(sessionHash, Date.now(), env.AUTH_VERSION)
      .first());
  // code 让客户端区分“会话确实失效”和代理、门户页等返回的 401，只有前者才清除本机数据。
  if (!allowed)
    return json({ error: "请登录后继续同步", code: "session_invalid" }, 401);
  if (path === "/api/me") return json({ username: env.AUTH_USERNAME });
  if (path === "/api/logout" && method === "POST") {
    await env.DB.prepare("DELETE FROM sessions WHERE token=?")
      .bind(sessionHash)
      .run();
    const r = json({ ok: true });
    r.headers.set("Set-Cookie", cookie(req, "", 0));
    return r;
  }
  if (path === "/api/changes" && method === "GET") {
    const since = Math.max(0, Number(url.searchParams.get("since")) || 0);
    const latest = await env.DB.prepare(
      "SELECT COALESCE(MAX(seq),0) AS seq FROM changes",
    ).first<{ seq: number }>();
    const upper = Math.min(
      Number(url.searchParams.get("until")) || latest!.seq,
      latest!.seq,
    );
    // 同一条记录在本次同步范围内改过多次时，只发最后一个版本；中间版本对客户端没有用，
    // 却会让首次同步的下载量随编辑次数成倍增长。
    const result = await env.DB.prepare(
      "SELECT * FROM changes c WHERE c.seq>?1 AND c.seq<=?2 AND c.seq=(SELECT MAX(seq) FROM changes WHERE id=c.id AND seq<=?2) ORDER BY c.seq LIMIT 100",
    )
      .bind(since, upper)
      .all();
    // lite=1：笔记只带标题、摘要等元数据，正文在打开时通过 /api/records 下载。
    const lite = url.searchParams.get("lite") === "1";
    const rows = result.results
      .map(decode)
      .map((r) => (lite && r.kind === "note" ? liteRecord(r) : r));
    const cursor = rows.length ? (result.results.at(-1) as any).seq : upper;
    return json({ changes: rows, cursor, until: upper, more: cursor < upper });
  }
  if (path === "/api/records" && method === "GET") {
    const ids = [
      ...new Set(
        (url.searchParams.get("ids") || "").split(",").filter(Boolean),
      ),
    ];
    if (!ids.length || ids.length > 50 || !ids.every((x) => uuid(x)))
      return json({ error: "参数无效" }, 400);
    const result = await env.DB.prepare(
      "SELECT id,kind,data,version,updated_at,deleted_at FROM records WHERE id IN (" +
        ids.map(() => "?").join(",") +
        ")",
    )
      .bind(...ids)
      .all();
    return json({ records: result.results.map(decode) });
  }
  if (path === "/api/search" && method === "GET") {
    const q = (url.searchParams.get("q") || "").trim();
    if (!q || q.length > 100) return json({ ids: [] });
    const pattern = "%" + q.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
    const result = await env.DB.prepare(
      "SELECT id FROM records WHERE kind='note' AND (json_extract(data,'$.title') LIKE ?1 ESCAPE '\\' OR json_extract(data,'$.plain') LIKE ?1 ESCAPE '\\') ORDER BY updated_at DESC LIMIT 500",
    )
      .bind(pattern)
      .all<{ id: string }>();
    return json({ ids: result.results.map((r) => r.id) });
  }
  if (path === "/api/mutate" && method === "POST") {
    const d = await body(req);
    if (
      !uuid(d.id) ||
      !uuid(d.mutationId) ||
      !["note", "notebook", "tag"].includes(d.kind) ||
      !Number.isSafeInteger(d.baseVersion) ||
      d.baseVersion < 0
    )
      return json({ error: "更新参数无效" }, 400);
    const prior = await env.DB.prepare(
      "SELECT result FROM mutations WHERE id=?",
    )
      .bind(d.mutationId)
      .first<{ result: string }>();
    if (prior) return json({ record: JSON.parse(prior.result) });
    // partial：客户端没有下载正文，只改了标题、笔记本、标签等。正文沿用服务器上
    // 同一版本的正文；版本已变化时按冲突处理。
    if (d.partial === true && d.kind === "note" && d.baseVersion > 0) {
      const base = await env.DB.prepare(
        "SELECT data FROM records WHERE id=? AND kind='note' AND version=?",
      )
        .bind(d.id, d.baseVersion)
        .first<{ data: string }>();
      if (!base) {
        const current = await env.DB.prepare("SELECT * FROM records WHERE id=?")
          .bind(d.id)
          .first();
        return json(
          { error: "版本冲突", current: current ? decode(current) : null },
          409,
        );
      }
      d.data = { ...d.data, body: JSON.parse(base.data).body };
    }
    const data = validateData(d.kind as Kind, d.data);
    const ids = assetIds(data.body);
    if (ids.length > 40) return json({ error: "单篇笔记最多 40 张图片" }, 400);
    if (ids.length) {
      const found = await env.DB.prepare(
        "SELECT id FROM assets WHERE id IN (" +
          ids.map(() => "?").join(",") +
          ")",
      )
        .bind(...ids)
        .all();
      if (found.results.length !== ids.length)
        return json({ error: "请等待图片上传完成" }, 422);
    }
    const timestamp = new Date().toISOString();
    const deleted = d.deleted ? timestamp : null;
    if (d.baseVersion === 0) {
      await env.DB.prepare(
        "INSERT INTO records(id,kind,data,version,updated_at,deleted_at,mutation_id) VALUES(?,?,?,1,?,?,?) ON CONFLICT(id) DO NOTHING",
      )
        .bind(
          d.id,
          d.kind,
          JSON.stringify(data),
          timestamp,
          deleted,
          d.mutationId,
        )
        .run();
    } else {
      await env.DB.prepare(
        "UPDATE records SET data=?,version=version+1,updated_at=?,deleted_at=?,mutation_id=? WHERE id=? AND kind=? AND version=?",
      )
        .bind(
          JSON.stringify(data),
          timestamp,
          deleted,
          d.mutationId,
          d.id,
          d.kind,
          d.baseVersion,
        )
        .run();
    }
    const committed = await env.DB.prepare(
      "SELECT result FROM mutations WHERE id=?",
    )
      .bind(d.mutationId)
      .first<{ result: string }>();
    if (committed) return json({ record: JSON.parse(committed.result) });
    const current = await env.DB.prepare("SELECT * FROM records WHERE id=?")
      .bind(d.id)
      .first();
    return json(
      { error: "版本冲突", current: current ? decode(current) : null },
      409,
    );
  }
  if (path === "/api/purge" && method === "POST") {
    // 彻底删除回收站里的笔记：正文、历史版本、幂等记录、变更日志一并清掉，
    // 只在变更日志里留一条不含内容的墓碑，让其他设备同步时删掉本机副本。
    const d = await body(req, 64 * 1024);
    if (
      !Array.isArray(d.ids) ||
      d.ids.length > 500 ||
      !d.ids.every((x: unknown) => uuid(x))
    )
      return json({ error: "删除参数无效" }, 400);
    const purged: string[] = [];
    const candidates = new Set<string>();
    for (const id of new Set<string>(d.ids)) {
      const record = await env.DB.prepare(
        "SELECT version,data FROM records WHERE id=? AND kind='note' AND deleted_at IS NOT NULL",
      )
        .bind(id)
        .first<{ version: number; data: string }>();
      if (!record) continue;
      const revisions = await env.DB.prepare(
        "SELECT data FROM revisions WHERE id=?",
      )
        .bind(id)
        .all<{ data: string }>();
      for (const row of [record, ...revisions.results])
        for (const a of assetIds(JSON.parse(row.data).body)) candidates.add(a);
      // 每条语句都以「仍是同一版本、仍在回收站」为前提，期间被恢复则整条跳过。
      const still =
        "EXISTS(SELECT 1 FROM records WHERE id=? AND version=? AND deleted_at IS NOT NULL)";
      const now = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare(
          `DELETE FROM mutations WHERE json_extract(result,'$.id')=? AND ${still}`,
        ).bind(id, id, record.version),
        env.DB.prepare(`DELETE FROM revisions WHERE id=? AND ${still}`).bind(
          id,
          id,
          record.version,
        ),
        env.DB.prepare(`DELETE FROM changes WHERE id=? AND ${still}`).bind(
          id,
          id,
          record.version,
        ),
        env.DB.prepare(
          `INSERT INTO changes(id,kind,data,version,updated_at,deleted_at) SELECT id,'note','{"title":"","purged":true}',version+1,?,? FROM records WHERE id=? AND version=? AND deleted_at IS NOT NULL`,
        ).bind(now, now, id, record.version),
        env.DB.prepare(
          "DELETE FROM records WHERE id=? AND version=? AND deleted_at IS NOT NULL",
        ).bind(id, record.version),
      ]);
      if (
        !(await env.DB.prepare("SELECT 1 FROM records WHERE id=?")
          .bind(id)
          .first())
      )
        purged.push(id);
    }
    // 图片只有在任何笔记和历史版本都不再引用时才删除。
    const removedAssets: string[] = [];
    for (const a of candidates) {
      const used = await env.DB.prepare(
        "SELECT 1 FROM records WHERE instr(data,?)>0 UNION ALL SELECT 1 FROM revisions WHERE instr(data,?)>0 LIMIT 1",
      )
        .bind(a, a)
        .first();
      if (used) continue;
      await env.IMAGES.delete(a);
      await env.DB.prepare("DELETE FROM assets WHERE id=?").bind(a).run();
      removedAssets.push(a);
    }
    return json({ purged, removedAssets });
  }
  if (path.startsWith("/api/history/") && method === "GET") {
    const id = path.split("/").at(-1);
    if (!uuid(id)) return json({ error: "ID 无效" }, 400);
    const rows = await env.DB.prepare(
      "SELECT * FROM revisions WHERE id=? ORDER BY version DESC LIMIT 100",
    )
      .bind(id)
      .all();
    return json({ revisions: rows.results.map(decode) });
  }
  if (path === "/api/usage") {
    const counts = await env.DB.prepare(
      "SELECT kind,COUNT(*) AS count FROM records GROUP BY kind",
    ).all();
    const images = await env.DB.prepare(
      "SELECT COUNT(*) AS count,COALESCE(SUM(size),0) AS bytes FROM assets",
    ).first();
    return json({ counts: counts.results, images });
  }
  if (path.startsWith("/api/assets/")) {
    const id = path.split("/").at(-1);
    if (!uuid(id)) return json({ error: "图片 ID 无效" }, 400);
    if (method === "PUT") {
      const mime = req.headers.get("Content-Type")?.split(";")[0] || "";
      const size = Number(req.headers.get("Content-Length"));
      if (
        !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mime)
      )
        return json(
          { error: "支持 JPG、PNG、WebP 和 GIF；HEIC 请先转换为 JPEG" },
          415,
        );
      if (!size || size > 20 * 1024 * 1024)
        return json({ error: "图片最大 20 MB" }, 413);
      if (
        await env.DB.prepare("SELECT id FROM assets WHERE id=?")
          .bind(id)
          .first()
      )
        return json({ ok: true });
      if (!req.body) return json({ error: "图片内容为空" }, 400);
      const stream = new FixedLengthStream(size);
      let prefix = new Uint8Array(0),
        checked = false;
      const inspect = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          if (!checked) {
            const joined = new Uint8Array(
              Math.min(12, prefix.length + chunk.length),
            );
            joined.set(prefix);
            joined.set(
              chunk.subarray(0, joined.length - prefix.length),
              prefix.length,
            );
            prefix = joined;
            if (prefix.length >= 12) {
              const b = prefix;
              const text = new TextDecoder();
              const valid =
                (mime === "image/png" &&
                  b[0] === 137 &&
                  b[1] === 80 &&
                  b[2] === 78 &&
                  b[3] === 71) ||
                (mime === "image/jpeg" &&
                  b[0] === 255 &&
                  b[1] === 216 &&
                  b[2] === 255) ||
                (mime === "image/gif" &&
                  /^GIF8[79]a$/.test(text.decode(b.slice(0, 6)))) ||
                (mime === "image/webp" &&
                  text.decode(b.slice(0, 4)) === "RIFF" &&
                  text.decode(b.slice(8, 12)) === "WEBP");
              if (!valid) throw Error("图片格式无效");
              checked = true;
            }
          }
          controller.enqueue(chunk);
        },
        flush() {
          if (!checked) throw Error("图片内容无效");
        },
      });
      const transfer = req.body
        .pipeThrough(inspect)
        .pipeTo(stream.writable)
        .then(
          () => null,
          (e) => e,
        );
      let object: R2Object | null;
      try {
        object = await env.IMAGES.put(id, stream.readable, {
          onlyIf: { etagDoesNotMatch: "*" },
          httpMetadata: { contentType: mime },
        });
      } catch (e) {
        await stream.readable.cancel().catch(() => {});
        await transfer;
        throw e;
      }
      if (!object) {
        await stream.readable.cancel().catch(() => {});
        await transfer;
        object = await env.IMAGES.head(id);
      } else {
        const failure = await transfer;
        if (failure) throw failure;
      }
      if (!object) throw Error("图片上传失败");
      // A previous request may have stored the object but lost its D1 acknowledgement.
      // Register the immutable object's metadata, never metadata from a retry body.
      await env.DB.prepare("INSERT OR IGNORE INTO assets VALUES(?,?,?,?)")
        .bind(
          id,
          object.httpMetadata?.contentType || mime,
          object.size,
          new Date().toISOString(),
        )
        .run();
      return json({ ok: true });
    }
    if (method === "GET") {
      if (
        !(await env.DB.prepare("SELECT id FROM assets WHERE id=?")
          .bind(id)
          .first())
      )
        return json({ error: "图片不存在" }, 404);
      const object = await env.IMAGES.get(id);
      if (!object) return json({ error: "图片不存在" }, 404);
      return new Response(object.body, {
        headers: {
          "Content-Type":
            object.httpMetadata?.contentType || "application/octet-stream",
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'",
        },
      });
    }
  }
  return json({ error: "接口不存在" }, 404);
}
export default {
  async fetch(req: Request, raw: Env) {
    const env: Env = {
      ...raw,
      AUTH_USERNAME: raw.AUTH_USERNAME || "owner",
      AUTH_VERSION: raw.AUTH_VERSION || "1",
    };
    try {
      if (new URL(req.url).pathname.startsWith("/api/"))
        await ensureSchema(env.DB);
      const response = await route(req, env);
      const r = new Response(response.body, response);
      r.headers.set("X-Content-Type-Options", "nosniff");
      r.headers.set("Referrer-Policy", "same-origin");
      r.headers.set("X-Frame-Options", "DENY");
      return r;
    } catch (e) {
      const message = e instanceof Error ? e.message : "请求失败";
      const validation = /无效|超出|超过|最多|不支持|仅支持|过大/.test(message);
      return json(
        { error: validation ? message : "服务暂时不可用，请稍后重试" },
        validation ? 400 : 500,
      );
    }
  },
};
