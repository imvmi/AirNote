import type { DocNode, LocalRecord } from "./types";
import { db, imageBlob } from "./db";
import { loadBody } from "./sync";
import { imageFrameWidth } from "./imageSize";
const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
async function html(n: DocNode): Promise<string> {
  let content = n.text
    ? escape(n.text)
    : (await Promise.all((n.content || []).map(html))).join("");
  for (const m of n.marks || []) {
    if (m.type === "link")
      content = `<a href="${escape(String(m.attrs?.href || ""))}">${content}</a>`;
    else {
      const tag = (
        {
          bold: "strong",
          italic: "em",
          strike: "s",
          code: "code",
          highlight: "mark",
          underline: "u",
        } as Record<string, string>
      )[m.type];
      if (tag) content = `<${tag}>${content}</${tag}>`;
    }
  }
  if (n.type === "image") {
    const blob = await imageBlob(String(n.attrs?.assetId));
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    const frame = imageFrameWidth(n.attrs?.width);
    const alt = escape(String(n.attrs?.alt || ""));
    // 行内块：相邻图片与编辑器里一样并排。
    return `<figure style="display:inline-block;vertical-align:top;margin:0 12px 16px 0;width:${frame.width};max-width:${frame.maxWidth}"><img style="width:100%;height:auto" src="${data}" alt="${alt}">${alt ? `<figcaption style="font-size:12px;color:#777;text-align:center">${alt}</figcaption>` : ""}</figure>`;
  }
  if (n.type === "hardBreak") return "<br>";
  if (n.type === "horizontalRule") return "<hr>";
  const tag = (
    {
      paragraph: "p",
      heading: "h" + (Number(n.attrs?.level) || 1),
      bulletList: "ul",
      orderedList: "ol",
      listItem: "li",
      taskList: "ul",
      taskItem: "li",
      blockquote: "blockquote",
      codeBlock: "pre",
      table: "table",
      tableRow: "tr",
      tableCell: "td",
      tableHeader: "th",
    } as Record<string, string>
  )[n.type];
  return tag
    ? `<${tag}>${n.type === "taskItem" ? (n.attrs?.checked ? "☑ " : "☐ ") : ""}${content}</${tag}>`
    : content;
}
export function markdown(n: DocNode): string {
  const children = n.content || [];
  let t =
    n.type === "text"
      ? (n.text || "").replace(/([\\`*_{}\[\]<>])/g, "\\$1")
      : children
          .map((c, i) =>
            // 相邻图片放在同一行，Markdown 渲染时也会并排。
            c.type === "image" && children[i + 1]?.type === "image"
              ? markdown(c).trimEnd() + " "
              : markdown(c),
          )
          .join("");
  for (const m of n.marks || []) {
    if (m.type === "bold") t = `**${t}**`;
    if (m.type === "italic") t = `*${t}*`;
    if (m.type === "strike") t = `~~${t}~~`;
    if (m.type === "code") t = "`" + (n.text || "").replace(/`/g, "\\`") + "`";
    if (m.type === "link")
      t = `[${t}](${String(m.attrs?.href || "").replace(/\)/g, "%29")})`;
  }
  switch (n.type) {
    case "heading":
      return "#".repeat(Number(n.attrs?.level) || 1) + " " + t + "\n\n";
    case "paragraph":
      return t + "\n\n";
    case "orderedList":
    case "bulletList":
    case "taskList":
      return (
        children
          .map((child, i) => {
            const prefix =
              n.type === "orderedList"
                ? `${Number(n.attrs?.start || 1) + i}. `
                : child.type === "taskItem"
                  ? `- [${child.attrs?.checked ? "x" : " "}] `
                  : "- ";
            return (
              prefix +
              markdown(child)
                .trim()
                .replace(/\n/g, "\n" + " ".repeat(prefix.length))
            );
          })
          .join("\n") + "\n\n"
      );
    case "codeBlock": {
      const code = children.map((c) => c.text || "").join("");
      const fence = "`".repeat(
        Math.max(3, ...(code.match(/`+/g) || []).map((x) => x.length + 1)),
      );
      return (
        fence +
        String(n.attrs?.language || "") +
        "\n" +
        code +
        "\n" +
        fence +
        "\n\n"
      );
    }
    case "blockquote":
      return "> " + t.trim().replace(/\n/g, "\n> ") + "\n\n";
    case "table": {
      const rows = children.map((row) =>
        (row.content || []).map((cell) =>
          markdown(cell).trim().replace(/\|/g, "\\|").replace(/\n+/g, "<br>"),
        ),
      );
      if (!rows.length) return "";
      const cols = Math.max(...rows.map((row) => row.length));
      const line = (row: string[]) =>
        "| " +
        Array.from({ length: cols }, (_, i) => row[i] || "").join(" | ") +
        " |";
      return (
        [
          line(rows[0]),
          line(Array(cols).fill("---")),
          ...rows.slice(1).map(line),
        ].join("\n") + "\n\n"
      );
    }
    case "image":
      return `![${String(n.attrs?.alt || "图片").replace(/\]/g, "\\]")}](${location.origin}/api/assets/${n.attrs?.assetId})\n\n`;
    case "horizontalRule":
      return "\n---\n\n";
    case "hardBreak":
      return "  \n";
    default:
      return t;
  }
}
export async function exportNote(
  note: LocalRecord,
  format: "html" | "md" | "json",
) {
  if (note.partial) {
    if (!navigator.onLine) throw Error("正文还没下载到本机，请联网后再导出");
    await loadBody(note.id);
    const full = await db.records.get(note.id);
    if (!full || full.partial) throw Error("正文下载失败，请稍后重试");
    note = full;
  }
  let text: string, mime: string;
  if (format === "html") {
    text =
      `<!doctype html><meta charset="UTF-8"><title>${escape(note.data.title)}</title><style>body{max-width:850px;margin:40px auto;padding:20px;font:17px/1.8 system-ui}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:8px}pre{white-space:pre-wrap}img{max-width:100%}</style><h1>${escape(note.data.title || "未命名笔记")}</h1>` +
      (await html(note.data.body!));
    mime = "text/html";
  } else if (format === "md") {
    text = "# " + note.data.title + "\n\n" + markdown(note.data.body!);
    mime = "text/markdown";
  } else {
    text = JSON.stringify(note, null, 2);
    mime = "application/json";
  }
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download =
    (note.data.title || "未命名笔记").replace(/[/\\:*?"<>|]/g, "_") +
    "." +
    format;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
