export type Kind = "note" | "notebook" | "tag";
export interface DocNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: DocNode[];
}
export interface NoteData {
  schemaVersion?: number;
  title: string;
  body?: DocNode;
  notebookId?: string;
  tags?: string[];
  favorite?: boolean;
  plain?: string;
  conflictOf?: string;
  /** 服务器上已彻底删除的墓碑，仅出现在变更日志里。 */
  purged?: boolean;
  /** 只同步了元数据的笔记：正文前 120 字和图片数，由服务器生成。 */
  summary?: string;
  imageCount?: number;
}
export interface RecordItem {
  id: string;
  kind: Kind;
  data: NoteData;
  version: number;
  updated_at: string;
  deleted_at: string | null;
}
export interface LocalRecord extends RecordItem {
  /** 只有标题、摘要等元数据，正文还没下载到本机。 */
  partial?: boolean;
  dirty?: boolean;
  mutationId?: string;
  error?: string;
}
export interface Asset {
  id: string;
  blob: Blob;
  mime: string;
  uploaded: boolean;
  createdAt: number;
}
export const emptyDoc: DocNode = {
  type: "doc",
  content: [{ type: "paragraph" }],
};
export function textOf(n?: DocNode): string {
  if (!n) return "";
  return (
    n.text ??
    (n.content
      ?.map(textOf)
      .join(
        [
          "doc",
          "bulletList",
          "orderedList",
          "taskList",
          "table",
          "tableRow",
        ].includes(n.type)
          ? "\n"
          : "",
      ) ||
      "")
  );
}
export function assetIds(n?: DocNode): string[] {
  if (!n) return [];
  return [
    ...new Set([
      ...(n.type === "image" && typeof n.attrs?.assetId === "string"
        ? [n.attrs.assetId]
        : []),
      ...(n.content || []).flatMap(assetIds),
    ]),
  ];
}
export const normalized = (s: string) =>
  s.normalize("NFKC").toLocaleLowerCase();
/** 只有空段落/空标题的正文：没有文字、图片、表格、分隔线、待办等任何内容。 */
function blankBody(n?: DocNode): boolean {
  if (!n?.content) return true;
  return n.content.every(
    (c) =>
      (c.type === "paragraph" || c.type === "heading") &&
      (c.content || []).every(
        (t) => t.type === "text" && !(t.text || "").trim(),
      ),
  );
}
/** 从未同步过、也什么都没写的新笔记：不上传，离开后丢弃。 */
export function isUnsavedBlank(r: LocalRecord): boolean {
  return (
    r.kind === "note" &&
    r.version === 0 &&
    !r.deleted_at &&
    !r.data.title.trim() &&
    !r.data.favorite &&
    !r.data.conflictOf &&
    blankBody(r.data.body)
  );
}
/** 需要上传到服务器的本机修改。 */
export const needsSync = (r: LocalRecord) => !!r.dirty && !isUnsavedBlank(r);

/** 列表、搜索用的正文文字：正文没下载时用服务器给的摘要。 */
export const noteText = (r: LocalRecord) =>
  r.partial ? r.data.summary || "" : textOf(r.data.body);
export const noteImageCount = (r: LocalRecord) =>
  r.partial ? r.data.imageCount || 0 : assetIds(r.data.body).length;
