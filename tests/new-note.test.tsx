// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import App from "../src/App";
import { db, setMeta } from "../src/db";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;

async function settle() {
  for (let i = 0; i < 5; i++)
    await act(() => new Promise((r) => setTimeout(r, 20)));
}
const titles = () =>
  [...container.querySelectorAll<HTMLInputElement>(".note-title")].map(
    (e) => e.value,
  );
async function newNote() {
  const btn = container.querySelector<HTMLButtonElement>(
    'button[title="新建笔记"]',
  )!;
  await act(async () => btn.click());
  await settle();
}

beforeEach(async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("offline"))),
  );
  await db.records.clear();
  await setMeta("signedIn", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<App />));
  await settle();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("新建笔记", () => {
  it("只显示新笔记自己的标题框，不残留上一篇的标题", async () => {
    await newNote();
    const id = (await db.records.toArray())[0].id;
    await act(async () => {
      await db.records.update(id, { "data.title": "米家扫拖机器人" });
    });
    await settle();
    expect(titles()).toEqual(["米家扫拖机器人"]);

    await newNote();
    expect(titles()).toEqual([""]);
    expect(container.querySelectorAll(".ProseMirror")).toHaveLength(1);
  });
});
