import { describe, it, expect } from "vitest";
import { validateData } from "../worker/validation";
import { normalized, textOf, assetIds } from "../src/types";
const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
describe("document boundary", () => {
  it("preserves Chinese and derives search text", () => {
    const d = validateData("note", {
      title: "想法",
      body: doc("中文与 English"),
    });
    expect(textOf(d.body)).toBe("中文与 English");
    expect(d.plain).toBe("中文与 English");
    expect(normalized("ＡBC")).toBe("abc");
  });
  it("rejects script URLs and unknown nodes", () => {
    expect(() =>
      validateData("note", {
        title: "",
        body: {
          type: "doc",
          content: [
            {
              type: "text",
              text: "x",
              marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
            },
          ],
        },
      }),
    ).toThrow();
    expect(() =>
      validateData("note", {
        title: "",
        body: { type: "doc", content: [{ type: "script" }] },
      }),
    ).toThrow();
  });
  it("bounds body, title and nesting", () => {
    expect(() =>
      validateData("note", { title: "a".repeat(301), body: doc("x") }),
    ).toThrow();
    expect(() =>
      validateData("note", { title: "", body: doc("x".repeat(600000)) }),
    ).toThrow();
    let body: any = doc("x");
    for (let i = 0; i < 45; i++) body = { type: "doc", content: [body] };
    expect(() => validateData("note", { title: "", body })).toThrow();
  });
  it("canonicalizes image source and ignores injected HTML", () => {
    const id = crypto.randomUUID();
    const d = validateData("note", {
      title: "",
      body: {
        type: "doc",
        content: [
          {
            type: "image",
            attrs: {
              assetId: id,
              src: "https://tracker.test",
              onerror: "alert(1)",
              width: 99999,
            },
          },
        ],
      },
    });
    expect(d.body?.content?.[0].attrs).toEqual({
      assetId: id,
      src: "asset:" + id,
      alt: "",
      title: null,
      width: 1200,
    });
    expect(assetIds(d.body)).toEqual([id]);
  });
});
