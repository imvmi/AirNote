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
{
  const rows = changes.d.changes.filter((r) => r.id === id);
  check(
    rows.length === 1 &&
      rows[0].version === restore.d.record.version &&
      rows[0].deleted_at === null &&
      changes.d.cursor > 0,
    "change log reports only the latest state (restored after delete) and a monotonic cursor",
  );
}
// 清空回收站：彻底删除正文、历史和独占图片，只留无内容墓碑
const trashId = crypto.randomUUID(),
  trashImage = crypto.randomUUID(),
  sharedImage = crypto.randomUUID();
for (const img of [trashImage, sharedImage])
  await fetch(base + "/api/assets/" + img, {
    method: "PUT",
    headers: { Origin: base, Cookie: cookie, "Content-Type": "image/png" },
    body: png,
  });
const imageNode = (assetId) => ({ type: "image", attrs: { assetId } });
const keeperId = crypto.randomUUID();
await call("/mutate", "POST", {
  id: keeperId,
  kind: "note",
  baseVersion: 0,
  mutationId: crypto.randomUUID(),
  data: {
    title: "保留",
    body: { type: "doc", content: [imageNode(sharedImage)] },
  },
});
const secret = "回收站机密内容";
await call("/mutate", "POST", {
  id: trashId,
  kind: "note",
  baseVersion: 0,
  mutationId: crypto.randomUUID(),
  data: {
    title: secret,
    body: {
      type: "doc",
      content: [imageNode(trashImage), imageNode(sharedImage)],
    },
  },
});
const trashed = await call("/mutate", "POST", {
  id: trashId,
  kind: "note",
  baseVersion: 1,
  mutationId: crypto.randomUUID(),
  deleted: true,
  data: {
    title: secret,
    body: {
      type: "doc",
      content: [imageNode(trashImage), imageNode(sharedImage)],
    },
  },
});
check(trashed.r.status === 200, "note moved to trash");
const purge = await call("/purge", "POST", { ids: [trashId, id, keeperId] });
check(
  purge.r.status === 200 &&
    purge.d.purged.length === 1 &&
    purge.d.purged[0] === trashId,
  "purge removes only notes that are in the trash",
);
check(
  purge.d.removedAssets.length === 1 && purge.d.removedAssets[0] === trashImage,
  "purge deletes images no other note uses",
);
const goneImage = await fetch(base + "/api/assets/" + trashImage, {
  headers: { Cookie: cookie },
});
const keptImage = await fetch(base + "/api/assets/" + sharedImage, {
  headers: { Cookie: cookie },
});
check(
  goneImage.status === 404 && keptImage.status === 200,
  "shared image survives purge",
);
check(
  (await call("/history/" + trashId)).d.revisions.length === 0,
  "purge removes history",
);
let feed = [],
  since = 0;
while (true) {
  const page = await call("/changes?since=" + since);
  feed.push(...page.d.changes);
  since = page.d.cursor;
  if (!page.d.more) break;
}
const rows = feed.filter((r) => r.id === trashId);
check(
  rows.length === 1 &&
    rows[0].data.purged === true &&
    !JSON.stringify(feed).includes(secret),
  "change log keeps only a content-free tombstone",
);
check(
  (await call("/purge", "POST", { ids: ["x"] })).r.status === 400,
  "purge rejects invalid ids",
);
{
  const before = (await call("/changes?since=" + since)).d.cursor;
  const editedId = crypto.randomUUID();
  let version = 0;
  for (const title of ["第一版", "第二版", "第三版"]) {
    const { d } = await call("/mutate", "POST", {
      id: editedId,
      kind: "note",
      baseVersion: version,
      mutationId: crypto.randomUUID(),
      deleted: false,
      data: {
        title,
        body: { type: "doc", content: [] },
        notebookId: "inbox",
        tags: [],
      },
    });
    version = d.record.version;
  }
  const collect = async (from) => {
    const all = [];
    while (true) {
      const page = await call("/changes?since=" + from);
      all.push(...page.d.changes);
      from = page.d.cursor;
      if (!page.d.more) return all;
    }
  };
  const full = (await collect(0)).filter((r) => r.id === editedId);
  const recent = (await collect(before)).filter((r) => r.id === editedId);
  check(
    full.length === 1 &&
      full[0].data.title === "第三版" &&
      recent.length === 1 &&
      recent[0].version === version,
    "sync sends only the latest version of a note edited several times",
  );
  await call("/mutate", "POST", {
    id: editedId,
    kind: "note",
    baseVersion: version,
    mutationId: crypto.randomUUID(),
    deleted: true,
    data: {
      title: "第三版",
      body: { type: "doc", content: [] },
      notebookId: "inbox",
      tags: [],
    },
  });
  const deleted = (await collect(before)).filter((r) => r.id === editedId);
  check(
    deleted.length === 1 && deleted[0].deleted_at,
    "a deletion that is the latest state still reaches other devices",
  );
}
{
  const liteId = crypto.randomUUID();
  const body = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "只在正文里的暗号" }],
      },
    ],
  };
  const created = await call("/mutate", "POST", {
    id: liteId,
    kind: "note",
    baseVersion: 0,
    mutationId: crypto.randomUUID(),
    deleted: false,
    data: { title: "元数据同步", body, notebookId: "inbox", tags: [] },
  });
  const feed = (await call("/changes?lite=1&since=0")).d.changes;
  const row = feed.find((r) => r.id === liteId);
  check(
    row &&
      row.data.body === undefined &&
      row.data.plain === undefined &&
      row.data.summary === "只在正文里的暗号" &&
      row.data.title === "元数据同步",
    "lite changes carry title and summary but no body",
  );
  const fetched = await call("/records?ids=" + liteId);
  check(
    fetched.d.records.length === 1 &&
      fetched.d.records[0].data.body.content[0].content[0].text ===
        "只在正文里的暗号",
    "records endpoint returns the full body",
  );
  check(
    (await call("/records?ids=nope")).r.status === 400,
    "records endpoint rejects invalid ids",
  );
  const found = await call("/search?q=" + encodeURIComponent("暗号"));
  const none = await call("/search?q=" + encodeURIComponent("100%"));
  check(
    found.d.ids.includes(liteId) && !none.d.ids.includes(liteId),
    "server search matches body text and escapes LIKE wildcards",
  );
  const renamed = await call("/mutate", "POST", {
    id: liteId,
    kind: "note",
    baseVersion: created.d.record.version,
    mutationId: crypto.randomUUID(),
    deleted: false,
    partial: true,
    data: { title: "只改标题", notebookId: "inbox", tags: [] },
  });
  check(
    renamed.r.status === 200 &&
      renamed.d.record.data.title === "只改标题" &&
      renamed.d.record.data.body.content[0].content[0].text ===
        "只在正文里的暗号",
    "partial mutation keeps the server body",
  );
  const stale = await call("/mutate", "POST", {
    id: liteId,
    kind: "note",
    baseVersion: created.d.record.version,
    mutationId: crypto.randomUUID(),
    deleted: false,
    partial: true,
    data: { title: "过期的修改", notebookId: "inbox", tags: [] },
  });
  check(
    stale.r.status === 409 && stale.d.current.data.title === "只改标题",
    "partial mutation on a stale version is a conflict",
  );
}
await call("/logout", "POST", {});
check((await call("/me")).r.status === 401, "logout revokes server session");
console.log(`Integration checks passed: ${count}`);
