import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";

/** 手机上从屏幕最左边缘开始的滑动留给 Safari 的「返回」手势。 */
const EDGE = 24;
/** 横向移动超过这个距离才判断方向，避免误触。 */
const SLOP = 10;
/** 拖过侧边栏宽度的三分之一，松手才执行打开/收起，否则恢复原状。 */
const THRESHOLD = 1 / 3;
/** 这些区域里的横向滑动有自己的用途（滚动工具栏、表格、选中文字等）。 */
const IGNORE =
  "input, textarea, select, [contenteditable='true'], .toolbar, .table-actions, table, .lightbox, .modal-overlay, .prompt-modal";

/**
 * 手机端侧边栏的滑动手势：向右滑打开，向左滑收起，侧边栏跟随手指移动。
 * 拖动期间直接写内联样式，松手后清掉内联样式，交给 CSS 过渡完成动画。
 */
export function useSidebarSwipe(
  open: boolean,
  setOpen: (open: boolean) => void,
) {
  const state = useRef({ open, setOpen });
  state.current = { open, setOpen };
  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 800px)");
    let drag:
      | {
          x: number;
          y: number;
          width: number;
          startOpen: boolean;
          locked: boolean;
          offset: number;
        }
      | undefined;
    const sidebar = () => document.querySelector<HTMLElement>(".sidebar");
    const scrim = () => document.querySelector<HTMLElement>(".sidebar-scrim");
    function paint(offset: number, width: number) {
      const s = sidebar(),
        c = scrim();
      if (s) {
        s.style.transition = "none";
        s.style.transform = `translateX(${offset - width}px)`;
      }
      if (c) {
        c.style.transition = "none";
        c.style.opacity = String(offset / width);
      }
    }
    function release() {
      for (const el of [sidebar(), scrim()]) {
        el?.style.removeProperty("transition");
        el?.style.removeProperty("transform");
        el?.style.removeProperty("opacity");
      }
    }
    function start(e: TouchEvent) {
      drag = undefined;
      if (!mobile.matches || e.touches.length !== 1) return;
      const t = e.touches[0];
      const target = e.target as Element;
      const { open } = state.current;
      if (!open) {
        // 打开：只在笔记列表上滑动时响应，避开屏幕边缘和编辑区。
        if (t.clientX < EDGE || !target.closest(".note-list")) return;
      }
      if (target.closest(IGNORE)) return;
      const width = sidebar()?.offsetWidth || 250;
      drag = {
        x: t.clientX,
        y: t.clientY,
        width,
        startOpen: open,
        locked: false,
        offset: open ? width : 0,
      };
    }
    function move(e: TouchEvent) {
      if (!drag) return;
      const t = e.touches[0];
      const dx = t.clientX - drag.x,
        dy = t.clientY - drag.y;
      if (!drag.locked) {
        if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
        // 竖向为主就是在滚动，放弃本次手势。
        if (Math.abs(dx) < Math.abs(dy) * 1.2) {
          drag = undefined;
          return;
        }
        // 方向不对（收起状态向左滑、打开状态向右滑）也不处理。
        if (drag.startOpen ? dx > 0 : dx < 0) {
          drag = undefined;
          return;
        }
        drag.locked = true;
        drag.x = t.clientX;
      }
      e.preventDefault();
      const moved = t.clientX - drag.x;
      drag.offset = Math.min(
        drag.width,
        Math.max(0, (drag.startOpen ? drag.width : 0) + moved),
      );
      paint(drag.offset, drag.width);
    }
    function end() {
      if (!drag) return;
      const { locked, startOpen, offset, width } = drag;
      drag = undefined;
      if (!locked) return;
      const progress = startOpen ? 1 - offset / width : offset / width;
      const next = progress >= THRESHOLD ? !startOpen : startOpen;
      // 先同步切换状态，再去掉内联样式，CSS 过渡会从手指松开的位置动画到终点。
      flushSync(() => state.current.setOpen(next));
      release();
    }
    document.addEventListener("touchstart", start, { passive: true });
    document.addEventListener("touchmove", move, { passive: false });
    document.addEventListener("touchend", end);
    document.addEventListener("touchcancel", end);
    return () => {
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchmove", move);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", end);
      release();
    };
  }, []);
}
