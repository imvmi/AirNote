export type ThemePref = "system" | "light" | "dark";

// 与 index.html 中的内联脚本保持一致
const KEY = "airnote-theme";
const COLORS = { light: "#f5f6f8", dark: "#15171d" };
const media = window.matchMedia("(prefers-color-scheme: dark)");

export function getThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

function resolve(pref: ThemePref): "light" | "dark" {
  return pref === "system" ? (media.matches ? "dark" : "light") : pref;
}

export function applyTheme(pref = getThemePref()) {
  const theme = resolve(pref);
  document.documentElement.dataset.theme = theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", COLORS[theme]);
}

export function setThemePref(pref: ThemePref) {
  try {
    if (pref === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    /* 隐私模式等无法写入时仅本次生效 */
  }
  applyTheme(pref);
}

// 跟随系统时，系统切换深浅色立即生效；其他标签页改了设置也同步
media.addEventListener("change", () => applyTheme());
window.addEventListener("storage", (e) => {
  if (e.key === KEY) applyTheme();
});
