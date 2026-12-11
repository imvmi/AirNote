// 把迁移文件拆成单条语句；触发器体内含分号，需读到 END; 为止。
export function statements(sql: string) {
  const out: string[] = [];
  let current: string[] = [];
  for (const line of sql.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("--")) continue;
    if (!current.length && /^PRAGMA\b/i.test(t)) continue;
    current.push(line);
    const trigger = /^CREATE\s+TRIGGER\b/i.test(current[0].trim());
    if (trigger ? /^END;$/i.test(t) : t.endsWith(";")) {
      out.push(
        current
          .join("\n")
          .trim()
          .replace(/;$/, "")
          .replace(
            /^CREATE\s+(TABLE|INDEX|TRIGGER)\s+(?!IF\s+NOT\s+EXISTS)/i,
            "CREATE $1 IF NOT EXISTS ",
          ),
      );
      current = [];
    }
  }
  if (current.join("").trim()) throw Error("迁移文件格式无效");
  return out;
}
