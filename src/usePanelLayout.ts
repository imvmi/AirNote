import { useEffect, useRef, useState } from "react";

const NAV_KEY = "airnote.navCollapsed";
const FOCUS_KEY = "airnote.focusMode";

/** 与 CSS 中的手机断点保持一致：窄屏下侧边栏本来就是抽屉，不使用收起/专注状态。 */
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
 * 桌面端左侧两栏的显示状态：
 * - navCollapsed：收起导航栏（笔记本、标签那一栏）
 * - focus：专注模式，同时隐藏导航栏和笔记列表，只留编辑区
 * 状态保存在本机，刷新后保持。快捷键：Ctrl/⌘ + \ 收起/展开导航栏，Ctrl/⌘ + Shift + \ 专注模式。
 */
export function usePanelLayout() {
  const [navCollapsed, setNavCollapsed] = useState(() => stored(NAV_KEY));
  const [focus, setFocus] = useState(() => stored(FOCUS_KEY));
  const current = useRef({ navCollapsed, focus });
  current.current = { navCollapsed, focus };
  useEffect(() => save(NAV_KEY, navCollapsed), [navCollapsed]);
  useEffect(() => save(FOCUS_KEY, focus), [focus]);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.code !== "Backslash" || !(e.ctrlKey || e.metaKey) || e.altKey)
        return;
      if (isNarrow()) return;
      e.preventDefault();
      if (e.shiftKey) setFocus(!current.current.focus);
      else if (current.current.focus) {
        // 专注模式下按 Ctrl+\ 视为退出专注并显示导航栏
        setFocus(false);
        setNavCollapsed(false);
      } else setNavCollapsed(!current.current.navCollapsed);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return { navCollapsed, setNavCollapsed, focus, setFocus };
}
