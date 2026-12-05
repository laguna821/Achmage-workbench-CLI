import { listen, pageRest } from "./bridge.ts";

/** Only the owning editor revalidates its preview's local assets. The page receives no file metadata or editor grant. */
export function watchHtmlPreviewAssets(url: string, invalidate: () => void) {
  const base = new URL(".", new URL(url, location.href));
  const assets = new Map<string, { accept: string; tag?: string }>();
  let timer = 0, active: AbortController | null = null, closed = false;

  function schedule(delay: number) {
    window.clearTimeout(timer);
    if (!closed && assets.size && pageRest.onScreen()) timer = window.setTimeout(check, delay);
  }
  async function check() {
    if (active || !pageRest.onScreen()) return;
    const controller = new AbortController();
    active = controller;
    let changed = false;
    try {
      for (const [path, asset] of assets) {
        const response = await fetch(path, { method: "HEAD", headers: { accept: asset.accept }, credentials: "omit", cache: "no-store", redirect: "error", signal: controller.signal });
        const tag = response.headers.get("etag") ?? String(response.status);
        if (asset.tag !== undefined && asset.tag !== tag) changed = true;
        asset.tag = tag;
      }
      if (changed && !closed && !controller.signal.aborted) invalidate();
    } catch { /* Retry an interrupted or temporarily unavailable asset when visible again. */ }
    finally {
      if (active === controller) active = null;
      schedule(8000);
    }
  }
  function receive(event: MessageEvent) {
    const msg = event.data;
    const preview = document.querySelector<HTMLIFrameElement>("iframe.preview-frame");
    if (!preview || event.source !== preview.contentWindow || msg?.type !== "wb:slideAssets" || !Array.isArray(msg.assets)) return;
    for (const entry of msg.assets.slice(0, 128)) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string" || entry[0].length > 4096) continue;
      let file: URL;
      try { file = new URL(entry[0]); } catch { continue; }
      if (file.origin !== base.origin || !file.pathname.startsWith(base.pathname) ||
          file.pathname === base.pathname + "document.html" || file.username || file.password) continue;
      if (!assets.has(file.href) && assets.size < 128) {
        assets.set(file.href, { accept: entry[1] === "link" ? "text/css,*/*;q=0.1" : entry[1] === "img" ? "image/*" : "*/*" });
      }
    }
    schedule(350);
  }
  function visibility() {
    if (pageRest.onScreen()) schedule(100);
    else { window.clearTimeout(timer); active?.abort(); }
  }
  const off = listen(msg => { if (msg.type === "office:shown") visibility(); });
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("message", receive);
  return () => {
    closed = true;
    off();
    active?.abort();
    window.clearTimeout(timer);
    window.removeEventListener("message", receive);
    document.removeEventListener("visibilitychange", visibility);
  };
}
