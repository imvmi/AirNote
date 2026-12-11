import {
  assetIds,
  textOf,
  type DocNode,
  type NoteData,
  type Kind,
} from "../src/types";
export const uuid = (s: unknown): s is string =>
  typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(s);
const nodes = new Set([
  "doc",
  "paragraph",
  "text",
  "heading",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "blockquote",
  "codeBlock",
  "hardBreak",
  "horizontalRule",
  "table",
  "tableRow",
  "tableHeader",
  "tableCell",
  "image",
]);
const marks = new Set([
  "bold",
  "italic",
  "strike",
  "code",
  "highlight",
  "link",
  "underline",
]);
export function validateData(kind: Kind, raw: unknown): NoteData {
  if (!raw || typeof raw !== "object") throw Error("内容格式无效");
  const d = raw as NoteData;
  if (d.schemaVersion !== undefined && d.schemaVersion !== 1)
    throw Error("文档版本不支持，请更新应用");
  if (typeof d.title !== "string" || d.title.length > 300)
    throw Error("标题最多 300 个字符");
  if (kind !== "note") return { title: d.title.trim() || "未命名" };
  if (new TextEncoder().encode(JSON.stringify(d.body)).length > 512 * 1024)
    throw Error("正文超过 512 KiB");
  let count = 0;
  function walk(n: DocNode, depth = 0): DocNode {
    if (!n || !nodes.has(n.type) || depth > 40 || ++count > 15000)
      throw Error("文档结构超出限制");
    const out: DocNode = { type: n.type };
    if (n.type === "text") {
      if (typeof n.text !== "string") throw Error("文本无效");
      out.text = n.text;
    }
    if (n.content) {
      if (!Array.isArray(n.content)) throw Error("节点无效");
      out.content = n.content.map((x) => walk(x, depth + 1));
    }
    const a = n.attrs || {};
    if (n.type === "heading")
      out.attrs = { level: Math.min(3, Math.max(1, Number(a.level) || 1)) };
    if (n.type === "orderedList")
      out.attrs = { start: Math.max(1, Number(a.start) || 1) };
    if (n.type === "taskItem") out.attrs = { checked: a.checked === true };
    if (n.type === "codeBlock")
      out.attrs = { language: String(a.language || "").slice(0, 40) };
    if (n.type === "tableCell" || n.type === "tableHeader")
      out.attrs = { colspan: 1, rowspan: 1, colwidth: null };
    if (n.type === "image") {
      if (!uuid(a.assetId)) throw Error("图片引用无效");
      out.attrs = {
        assetId: a.assetId,
        src: "asset:" + a.assetId,
        alt: String(a.alt || "").slice(0, 500),
        title: null,
        width: Math.min(1200, Math.max(100, Number(a.width) || 640)),
      };
    }
    if (n.marks) {
      if (!Array.isArray(n.marks)) throw Error("格式无效");
      out.marks = n.marks.map((m) => {
        if (!marks.has(m.type)) throw Error("格式不支持");
        if (m.type === "link") {
          const href = String(m.attrs?.href || "");
          if (!/^(https?:\/\/|mailto:)/i.test(href))
            throw Error("链接仅支持 HTTP、HTTPS 或邮件");
          return {
            type: m.type,
            attrs: { href, target: "_blank", rel: "noopener noreferrer" },
          };
        }
        return { type: m.type };
      });
    }
    return out;
  }
  if (d.body?.type !== "doc") throw Error("正文无效");
  const body = walk(d.body);
  if (d.notebookId && d.notebookId !== "inbox" && !uuid(d.notebookId))
    throw Error("笔记本无效");
  if (
    d.tags &&
    (!Array.isArray(d.tags) || d.tags.length > 30 || !d.tags.every(uuid))
  )
    throw Error("标签无效");
  return {
    schemaVersion: 1,
    title: d.title,
    body,
    plain: textOf(body),
    notebookId: d.notebookId || "inbox",
    tags: d.tags || [],
    favorite: d.favorite === true,
    ...(uuid(d.conflictOf) ? { conflictOf: d.conflictOf } : {}),
  };
}
export { assetIds };
