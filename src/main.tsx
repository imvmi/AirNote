import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { Dialogs } from "./dialog";
import "./style.css";
import "./theme";
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
    <Dialogs />
  </React.StrictMode>,
);
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").then((reg) => {
      if (reg.waiting)
        window.dispatchEvent(new CustomEvent("sw-update", { detail: reg }));
      reg.addEventListener("updatefound", () => {
        const worker = reg.installing;
        worker?.addEventListener("statechange", () => {
          if (
            worker.state === "installed" &&
            navigator.serviceWorker.controller
          )
            window.dispatchEvent(new CustomEvent("sw-update", { detail: reg }));
        });
      });
    });
  });
  const wasControlled = !!navigator.serviceWorker.controller;
  let refreshing = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (wasControlled && !refreshing) {
      refreshing = true;
      window.location.reload();
    }
  });
}
