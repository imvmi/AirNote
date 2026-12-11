document.getElementById("repair").onclick = async () => {
  try {
    document.getElementById("status").textContent = "正在修复…";
    setTimeout(() => {
      document.getElementById("status").textContent =
        "如果仍停留在此页，请点击下方“重新打开应用”。笔记和草稿会保留。";
    }, 5000);
    for (const r of await navigator.serviceWorker.getRegistrations())
      await r.unregister();
    for (const k of await caches.keys())
      if (k.startsWith("qingjian-shell-")) await caches.delete(k);
    location.replace("/");
  } catch {
    document.getElementById("status").textContent =
      "修复失败，请关闭其他笔记标签页后重试。";
  }
};
