import { useEffect, useRef, useState } from "react";

const NAV_KEY = "airnote.navCollapsed";
const LIST_KEY = "airnote.listCollapsed";

/** 与 CSS 中的手机断点保持一致：窄屏下侧边栏本来就是抽屉，不使用收起状态。 */
export const isNarrow = () => window.matchMedia("(max-width: 800px)").matches;

function stored(key: string) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}
function save(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // 隐私模式等情况下无法写入，忽略即可
  }
}

/**
 * 桌面端左侧两栏的收起状态，两栏各自独立：
 * - navCollapsed：导航栏（笔记本、标签）
 * - listCollapsed：笔记列表
 * 每栏标题右侧有「收起」按钮；收起后，「展开」按钮出现在右边一栏标题的最左侧。
 * 状态保存在本机。快捷键：Ctrl/⌘ + \ 导航栏，Ctrl/⌘ + Shift + \ 笔记列表。
 */
export function usePanelLayout() {
  const [navCollapsed, setNavCollapsed] = useState(() => stored(NAV_KEY));
  const [listCollapsed, setListCollapsed] = useState(() => stored(LIST_KEY));
  const current = useRef({ navCollapsed, listCollapsed });
  current.current = { navCollapsed, listCollapsed };
  useEffect(() => save(NAV_KEY, navCollapsed), [navCollapsed]);
  useEffect(() => save(LIST_KEY, listCollapsed), [listCollapsed]);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.code !== "Backslash" || !(e.ctrlKey || e.metaKey) || e.altKey)
        return;
      if (isNarrow()) return;
      e.preventDefault();
      if (e.shiftKey) setListCollapsed(!current.current.listCollapsed);
      else setNavCollapsed(!current.current.navCollapsed);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return { navCollapsed, setNavCollapsed, listCollapsed, setListCollapsed };
}
