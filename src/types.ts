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
