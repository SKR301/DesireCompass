import { mountCompassApp } from "./app.js";

mountCompassApp();

if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./service-worker.js").catch(() => {
      // The online app remains usable if the browser declines service worker registration.
    });
  });
}
