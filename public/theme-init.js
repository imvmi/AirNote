// 首帧前确定深浅色，避免闪白；逻辑与 src/theme.ts 保持一致
(function () {
  var pref = "system";
  try {
    pref = localStorage.getItem("airnote-theme") || "system";
  } catch (e) {}
  var dark =
    pref === "dark" ||
    (pref !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  if (dark)
    document
      .querySelector('meta[name="theme-color"]')
      .setAttribute("content", "#15171d");
})();
