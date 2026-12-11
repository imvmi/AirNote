import { useEffect, useRef } from "react";

/** 手机单栏布局（笔记列表和正文分屏显示）的断点，与 style.css 保持一致。 */
const SINGLE_PANE = "(max-width: 600px)";
/** 普通 Safari 里从屏幕最左边缘开始的滑动留给浏览器自己的「返回」。 */
const EDGE = 24;
/** 横向移动超过这个距离才判断方向。 */
const SLOP = 10;
/** 必须明显是横向：横向位移至少是竖向的这么多倍，否则当作上下滚动。 */
const RATIO = 1.5;
/** 按住超过这么久才开始移动，多半是在长按选字，不当作返回手势。 */
const HOLD_MS = 300;
/** 拖过屏幕宽度的这个比例，或者快速轻扫，松手即返回。 */
const THRESHOLD = 0.3;
const FLICK_PX = 50;
const FLICK_MS = 250;
const ANIM_MS = 180;
/** 这些区域里的横向滑动有自己的用途（横向滚动工具栏、表格、图片菜单、弹窗等）。 */
const IGNORE =
  "input, textarea, select, .toolbar, .table-actions, table, .tableWrapper, .image-menu, .dropdown, .menu-backdrop, .lightbox, .modal-overlay, .prompt-modal, .note-properties";

function standalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as { standalone?: boolean }).standalone === true
  );
}

/**
 * 手机上在笔记正文里从左向右滑，返回笔记列表（类似 iOS 的返回手势）。
 * 主屏幕 PWA 没有浏览器的返回手势，所以自己实现：正文跟随手指右移，
 * 松手时拖得够远或轻扫够快就返回，否则弹回原位。
 */
export function useSwipeBack(active: boolean, onBack: () => void) {
  const state = useRef({ active, onBack });
  state.current = { active, onBack };
  useEffect(() => {
    const single = window.matchMedia(SINGLE_PANE);
    let drag:
      | {
          x: number;
          y: number;
          t: number;
          locked: boolean;
          dx: number;
          el: HTMLElement;
        }
      | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const workspace = () => document.querySelector<HTMLElement>(".workspace");
    const app = () => document.querySelector<HTMLElement>(".app");
    function clear(el: HTMLElement) {
      app()?.classList.remove("swiping-back");
      el.style.removeProperty("transition");
      el.style.removeProperty("transform");
      el.style.removeProperty("box-shadow");
    }
    function start(e: TouchEvent) {
      drag = undefined;
      if (!state.current.active || !single.matches || e.touches.length !== 1)
        return;
      if (timer) return; // 上一次的返回动画还没结束
      const t = e.touches[0];
      const target = e.target as Element;
      const el = workspace();
      if (!el || !el.contains(target) || target.closest(IGNORE)) return;
      if (t.clientX < EDGE && !standalone()) return;
      // 已经选中了一段文字时，横向拖动多半是在调整选区。
      const sel = document.getSelection();
      if (sel && !sel.isCollapsed) return;
      drag = {
        x: t.clientX,
        y: t.clientY,
        t: e.timeStamp,
        locked: false,
        dx: 0,
        el,
      };
    }
    function move(e: TouchEvent) {
      if (!drag) return;
      const t = e.touches[0];
      const dx = t.clientX - drag.x,
        dy = t.clientY - drag.y;
      if (!drag.locked) {
        if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
        if (
          dx <= 0 ||
          dx < Math.abs(dy) * RATIO ||
          e.timeStamp - drag.t > HOLD_MS
        ) {
          drag = undefined;
          return;
        }
        drag.locked = true;
        drag.x = t.clientX;
        drag.t = e.timeStamp;
        // 拖动时把笔记列表垫在正文下面露出来，像 iOS 的返回一样。
        app()?.classList.add("swiping-back");
        drag.el.style.transition = "none";
        drag.el.style.boxShadow = "-8px 0 24px var(--shadow-color)";
      }
      e.preventDefault();
      drag.dx = Math.max(0, t.clientX - drag.x);
      drag.el.style.transform = `translateX(${drag.dx}px)`;
    }
    function end(e: TouchEvent) {
      if (!drag) return;
      const { locked, dx, el, t } = drag;
      drag = undefined;
      if (!locked) return;
      const width = el.offsetWidth || window.innerWidth;
      const back =
        dx > width * THRESHOLD || (dx > FLICK_PX && e.timeStamp - t < FLICK_MS);
      el.style.transition = `transform ${ANIM_MS}ms ease-out`;
      el.style.transform = back ? `translateX(${width}px)` : "translateX(0)";
      timer = setTimeout(() => {
        timer = undefined;
        if (back) state.current.onBack();
        clear(el);
      }, ANIM_MS);
    }
    document.addEventListener("touchstart", start, { passive: true });
    document.addEventListener("touchmove", move, { passive: false });
    document.addEventListener("touchend", end);
    function cancel(e: TouchEvent) {
      if (drag) drag.dx = 0;
      end(e);
    }
    document.addEventListener("touchcancel", cancel);
    return () => {
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchmove", move);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", cancel);
      if (timer) clearTimeout(timer);
      const el = workspace();
      if (el) clear(el);
      else app()?.classList.remove("swiping-back");
    };
  }, []);
}
