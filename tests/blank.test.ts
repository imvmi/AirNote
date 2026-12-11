import { describe, it, expect } from "vitest";
import {
  isUnsavedBlank,
  needsSync,
  emptyDoc,
  type LocalRecord,
} from "../src/types";
const note = (patch: Partial<LocalRecord> = {}, data = {}): LocalRecord => ({
  id: "n",
  kind: "note",
  version: 0,
  updated_at: "",
  deleted_at: null,
  dirty: true,
  data: { title: "", body: emptyDoc, tags: [], ...data },
  ...patch,
});
const p = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
describe("blank new notes", () => {
  it("treats an untouched new note as blank and never syncs it", () => {
    expect(isUnsavedBlank(note())).toBe(true);
    expect(isUnsavedBlank(note({}, { body: p("  ") }))).toBe(true);
    expect(needsSync(note())).toBe(false);
  });
  it("keeps notes with any content", () => {
    expect(isUnsavedBlank(note({}, { title: "标题" }))).toBe(false);
    expect(isUnsavedBlank(note({}, { body: p("字") }))).toBe(false);
    expect(
      isUnsavedBlank(
        note(
          {},
          {
            body: {
              type: "doc",
              content: [{ type: "image", attrs: { assetId: "a" } }],
            },
          },
        ),
      ),
    ).toBe(false);
    expect(
      isUnsavedBlank(
        note(
          {},
          { body: { type: "doc", content: [{ type: "horizontalRule" }] } },
        ),
      ),
    ).toBe(false);
    expect(isUnsavedBlank(note({}, { favorite: true }))).toBe(false);
    expect(needsSync(note({}, { title: "x" }))).toBe(true);
  });
  it("never discards a note that has already been synced", () => {
    expect(isUnsavedBlank(note({ version: 3 }))).toBe(false);
  });
});
