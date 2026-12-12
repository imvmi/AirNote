// 首次请求时自动建表，部署时无需手动执行 SQL。
// 建表语句直接取自 migrations/，与 `wrangler d1 migrations apply` 保持同一来源。
import initial from "../migrations/0001_initial.sql";
import totp from "../migrations/0002_totp.sql";
import { statements } from "./statements";

const MIGRATIONS: [string, string][] = [
  ["0001_initial.sql", initial],
  ["0002_totp.sql", totp],
];

let ready: Promise<void> | undefined;

export function ensureSchema(db: D1Database) {
  ready ||= init(db).catch((e) => {
    ready = undefined;
    throw e;
  });
  return ready;
}

async function init(db: D1Database) {
  // 与 wrangler 的迁移记录表一致，之后仍可用 wrangler 继续执行新迁移。
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)",
    )
    .run();
  const { results } = await db
    .prepare("SELECT name FROM d1_migrations")
    .all<{ name: string }>();
  const done = new Set(results.map((r) => r.name));
  for (const [name, sql] of MIGRATIONS) {
    if (done.has(name)) continue;
    await db.batch([
      ...statements(sql).map((s) => db.prepare(s)),
      db
        .prepare("INSERT OR IGNORE INTO d1_migrations(name) VALUES(?)")
        .bind(name),
    ]);
  }
}
