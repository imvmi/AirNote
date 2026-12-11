import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const base = process.env.TEST_URL || "http://127.0.0.1:8790";
const password =
  process.env.TEST_PASSWORD ||
  readFileSync(".dev.vars", "utf8").match(/AUTH_PASSWORD="([^"]+)"/)[1];
let cookie = "";
let count = 0;
const check = (v, message) => {
  assert.ok(v, message);
  count++;
  console.log("PASS", message);
};
async function call(
  path,
  method = "GET",
  data,
  authenticated = true,
  extra = {},
) {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      Origin: base,
      ...(authenticated ? { Cookie: cookie } : {}),
      ...(data ? { "Content-Type": "application/json" } : {}),
      ...extra,
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  let d;
  try {
    d = await r.json();
  } catch {}
  return { r, d };
}
check(
  (await call("/changes")).r.status === 401,
  "notes require authentication",
);
const login = await call("/login", "POST", { username: "owner", password });
check(login.r.status === 200, "password login works");
cookie = login.r.headers.get("set-cookie").split(";")[0];
check(
  login.r.headers.get("set-cookie").includes("HttpOnly"),
  "session cookie is HttpOnly",
);
check(
  (await call("/mutate", "POST", {}, true, { Origin: "https://other.test" })).r
    .status === 403,
  "cross origin mutation rejected",
);
const id = crypto.randomUUID(),
  mutationId = crypto.randomUUID();
const body = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "中文测试正文" }] },
  ],
};
const data = {
  id,
  kind: "note",
  baseVersion: 0,
  mutationId,
  data: { title: "集成测试", body, notebookId: "inbox", tags: [] },
};
let a = await call("/mutate", "POST", data);
check(a.r.status === 200 && a.d.record.version === 1, "create version 1");
const duplicate = await call("/mutate", "POST", data);
check(duplicate.d.record.version === 1, "retry returns original result");
const payload = {
  ...data,
  baseVersion: 1,
  mutationId: crypto.randomUUID(),
  data: { ...data.data, title: "设备 A" },
};
const races = await Promise.all([
  call("/mutate", "POST", payload),
  call("/mutate", "POST", {
    ...payload,
    mutationId: crypto.randomUUID(),
    data: { ...data.data, title: "设备 B" },
  }),
]);
check(
  races.filter((x) => x.r.status === 200).length === 1 &&
    races.filter((x) => x.r.status === 409).length === 1,
  "simultaneous edits accept one and reject stale writer",
);
const hist = await call("/history/" + id);
check(
  hist.d.revisions.length === 2,
  "rejected and duplicate operations create no phantom history",
);
const bad = await call("/mutate", "POST", {
  ...data,
  id: crypto.randomUUID(),
  mutationId: crypto.randomUUID(),
  data: {
    title: "invalid",
    body: { type: "doc", content: [{ type: "script" }] },
  },
});
check(bad.r.status === 400, "unsafe document rejected");
const imageId = crypto.randomUUID();
const imgbody = {
  type: "doc",
  content: [
    { type: "image", attrs: { assetId: imageId, src: "asset:" + imageId } },
  ],
};
check(
  (
    await call("/mutate", "POST", {
      ...data,
      id: crypto.randomUUID(),
      mutationId: crypto.randomUUID(),
      data: { title: "图片", body: imgbody },
    })
  ).r.status === 422,
  "unuploaded image reference rejected",
);
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS9sAAAAASUVORK5CYII=",
  "base64",
);
const upload = await fetch(base + "/api/assets/" + imageId, {
  method: "PUT",
  headers: { Origin: base, Cookie: cookie, "Content-Type": "image/png" },
  body: png,
});
check(upload.status === 200, "private R2 image upload works");
const image = await fetch(base + "/api/assets/" + imageId, {
  headers: { Cookie: cookie },
});
check(
  image.status === 200 &&
    Buffer.compare(Buffer.from(await image.arrayBuffer()), png) === 0,
  "image roundtrip preserves bytes",
);
check(
  (await fetch(base + "/api/assets/" + imageId)).status === 401,
  "image cannot be read without session",
);
check(
  (
    await call("/mutate", "POST", {
      ...data,
      id: crypto.randomUUID(),
      mutationId: crypto.randomUUID(),
      data: { title: "图片", body: imgbody },
    })
  ).r.status === 200,
  "uploaded image can be referenced",
);
const del = await call("/mutate", "POST", {
  ...data,
  baseVersion: 2,
  mutationId: crypto.randomUUID(),
  deleted: true,
});
check(
  del.r.status === 200 && del.d.record.deleted_at,
  "delete becomes versioned tombstone",
);
const stale = await call("/mutate", "POST", {
  ...data,
  baseVersion: 2,
  mutationId: crypto.randomUUID(),
});
check(
  stale.r.status === 409 && stale.d.current.deleted_at,
  "stale device cannot resurrect deleted note",
);
const restore = await call("/mutate", "POST", {
  ...data,
  baseVersion: 3,
  mutationId: crypto.randomUUID(),
  deleted: false,
});
check(
  restore.r.status === 200 && restore.d.record.deleted_at === null,
  "explicit restore creates new version",
);
const changes = await call("/changes");
check(
  changes.d.changes.some((r) => r.id === id && r.deleted_at) &&
    changes.d.cursor > 0,
  "change log includes deletion and monotonic cursor",
);
await call("/logout", "POST", {});
check((await call("/me")).r.status === 401, "logout revokes server session");
console.log(`Integration checks passed: ${count}`);
