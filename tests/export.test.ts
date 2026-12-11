// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { markdown } from "../src/export";
const p = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
describe("Markdown export", () => {
  it("preserves table cell boundaries and escapes Markdown pipe characters", () => {
    const cell = (text: string) => ({ type: "tableCell", content: [p(text)] });
    const value = markdown({
      type: "table",
      content: [
        { type: "tableRow", content: [cell("项目"), cell("说明")] },
        { type: "tableRow", content: [cell("周末"), cell("散步 | 阅读")] },
      ],
    });
    expect(value).toBe(
      "| 项目 | 说明 |\n| --- | --- |\n| 周末 | 散步 \\| 阅读 |\n\n",
    );
  });
  it("keeps ordered-list numbering and literal code content", () => {
    expect(
      markdown({
        type: "orderedList",
        attrs: { start: 3 },
        content: [
          { type: "listItem", content: [p("第一项")] },
          { type: "listItem", content: [p("第二项")] },
        ],
      }),
    ).toContain("3. 第一项\n4. 第二项");
    expect(
      markdown({
        type: "codeBlock",
        attrs: { language: "js" },
        content: [{ type: "text", text: "a * b;\n```" }],
      }),
    ).toBe("````js\na * b;\n```\n````\n\n");
  });
});
describe("Markdown export of images", () => {
  it("puts adjacent images on one line so they render side by side", () => {
    const img = (id: string) => ({
      type: "image",
      attrs: { assetId: id, alt: id },
    });
    const value = markdown({
      type: "doc",
      content: [img("a"), img("b"), p("文字"), img("c")],
    });
    expect(value).toBe(
      `![a](${location.origin}/api/assets/a) ![b](${location.origin}/api/assets/b)\n\n文字\n\n![c](${location.origin}/api/assets/c)\n\n`,
    );
  });
});
