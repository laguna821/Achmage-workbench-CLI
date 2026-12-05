import { useEffect, useRef } from "react";
import { listen, pageRest } from "./bridge.ts";

interface Props {
  url: string;
  version: number;
  assetVersion: number;
  deck: { count: number; current: number; width: number; height: number };
  onPick(index: number): void;
  label: string;
  slideLabel(index: number): string;
}

const THUMB_WIDTH = 112;
const EDIT_QUIET_MS = 650;

function slideFrame(width: number, height: number) {
  const frame = document.createElement("iframe");
  frame.className = "slide-thumb-frame";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("aria-hidden", "true");
  frame.referrerPolicy = "no-referrer";
  frame.tabIndex = -1;
  frame.style.width = width + "px";
  frame.style.height = height + "px";
  frame.style.transform = `scale(${THUMB_WIDTH / width})`;
  return frame;
}

function staticSlide(html: string) {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  const policy = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline' http: https: data:; img-src http: https: blob: data:; font-src http: https: data:; form-action 'none'; frame-src 'none'; object-src 'none'`;
  // The only executable script restores the original scroll offsets after layout, including nested scrollers.
  const restore = `function restore(){for(const el of document.querySelectorAll('[data-wb-slide-scroll]')){const [x,y]=el.getAttribute('data-wb-slide-scroll').split(',').map(Number);el.scrollLeft=x;el.scrollTop=y}}addEventListener('DOMContentLoaded',restore);addEventListener('load',restore);`;
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><script nonce="${nonce}">${restore}</script>${html}`;
}

export function WorkbenchSlideRail({ url, version, assetVersion, deck, onPick, label, slideLabel }: Props) {
  const rail = useRef<HTMLElement>(null);
  const rendererHost = useRef<HTMLSpanElement>(null);
  const current = useRef(deck.current);
  current.current = deck.current;
  const wake = useRef<() => void>(() => {});
  const input = useRef({ last: 0, composing: false });
  const { width, height, count } = deck;

  useEffect(() => {
    rail.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
    wake.current();
  }, [deck.current]);

  useEffect(() => {
    const nav = rail.current, host = rendererHost.current;
    if (!nav || !host) return;
    const slots = [...nav.querySelectorAll<HTMLElement>(".slide-thumb-holder")];
    const visible = new Set<number>();
    const cache = new Map<number, string | null>();
    let worker: HTMLIFrameElement | null = null, ready = false, pending: number | null = null;
    let timer = 0, deadline = 0;
    const firstDraw = Date.now() + 160;
    const onScreen = () => pageRest.onScreen() && nav.clientWidth > 0 && nav.clientHeight > 0;

    function stopWorker() {
      window.clearTimeout(deadline);
      worker?.remove();
      worker = null;
      pending = null;
      ready = false;
    }
    function display(index: number) {
      const slot = slots[index], html = cache.get(index);
      if (!slot || html === undefined || !visible.has(index) || !onScreen()) return;
      const frame = slideFrame(width, height);
      if (html === null) {
        frame.dataset.liveSlide = String(index);
        frame.src = url + "?slide=" + version + "-" + index;
      } else {
        frame.dataset.snapshot = String(index);
        frame.srcdoc = staticSlide(html);
      }
      slot.replaceChildren(frame);
    }
    function schedule(delay = 40) {
      window.clearTimeout(timer);
      const quietUntil = Math.max(firstDraw, input.current.last + EDIT_QUIET_MS);
      if (!input.current.composing && onScreen()) timer = window.setTimeout(pump, Math.max(delay, quietUntil - Date.now()));
    }
    function pump() {
      if (!onScreen() || input.current.composing || pending !== null) return;
      const index = [current.current, ...visible].find(i => visible.has(i) && !cache.has(i));
      if (index === undefined) return;
      if (!worker) {
        worker = slideFrame(width, height);
        worker.className = "slide-thumb-renderer";
        worker.src = url + "?slide=" + version + "-rail&wbSlides=1";
        host!.replaceChildren(worker);
        deadline = window.setTimeout(() => {
          stopWorker();
          cache.set(index, null);
          display(index);
          schedule();
        }, 8000);
        return;
      }
      if (!ready) return;
      pending = index;
      worker.contentWindow?.postMessage({ type: "wb:captureSlide", version, index }, "*");
      deadline = window.setTimeout(() => {
        stopWorker();
        cache.set(index, null);
        display(index);
        schedule();
      }, 8000);
    }
    function onMessage(e: MessageEvent) {
      const msg = e.data;
      if (!msg || msg.version !== version || !onScreen()) return;
      if (worker && e.source === worker.contentWindow) {
        if (msg.type === "gx:ready") worker.contentWindow?.postMessage({ type: "gx:setMode", mode: "browse" }, "*");
        if (msg.type === "gx:slides" && msg.count >= 2 && !ready) {
          ready = true;
          window.clearTimeout(deadline);
          schedule();
        }
        if (msg.type === "wb:slideSnapshot" && pending !== null && msg.index === pending) {
          const index = pending;
          pending = null;
          window.clearTimeout(deadline);
          cache.set(index, typeof msg.html === "string" && msg.html.length > 0 && msg.html.length <= 1_000_000 ? msg.html : null);
          display(index);
          if (cache.size > 24) for (const old of cache.keys()) {
            if (!visible.has(old)) cache.delete(old);
            if (cache.size <= 24) break;
          }
          schedule();
        }
      } else if (msg.type === "gx:ready") {
        const live = [...nav!.querySelectorAll<HTMLIFrameElement>("[data-live-slide]")].find(frame => frame.contentWindow === e.source);
        live?.contentWindow?.postMessage({ type: "gx:setMode", mode: "browse" }, "*");
        live?.contentWindow?.postMessage({ type: "gx:thumbnail", slide: Number(live.dataset.liveSlide) }, "*");
      }
    }
    function visibility() {
      if (onScreen()) {
        for (const i of visible) if (!slots[i]?.firstChild) display(i);
        schedule();
      } else {
        window.clearTimeout(timer);
        stopWorker();
        nav!.querySelectorAll("[data-live-slide]").forEach(frame => frame.remove());
      }
    }
    function edited() {
      input.current.last = Date.now();
      if (pending !== null) stopWorker();
      schedule();
    }
    function startComposition() { input.current.composing = true; edited(); }
    function endComposition() { input.current.composing = false; edited(); }
    function themeChanged() { cache.clear(); stopWorker(); schedule(); }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const index = Number((entry.target as HTMLElement).dataset.slideIndex);
        if (entry.isIntersecting && entry.intersectionRect.height > 0) {
          visible.add(index);
          if (!slots[index]!.firstChild) display(index);
        } else {
          visible.delete(index);
          slots[index]!.replaceChildren();
        }
      }
      schedule();
    }, { root: nav });
    slots.forEach(slot => observer.observe(slot));
    const size = new ResizeObserver(visibility);
    size.observe(nav);
    const theme = new MutationObserver(themeChanged);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const colors = window.matchMedia("(prefers-color-scheme: dark)");
    colors.addEventListener("change", themeChanged);
    const unlisten = listen(msg => { if (msg.type === "office:shown") visibility(); });
    window.addEventListener("message", onMessage);
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("beforeinput", edited, true);
    document.addEventListener("compositionstart", startComposition, true);
    document.addEventListener("compositionend", endComposition, true);
    wake.current = schedule;
    return () => {
      wake.current = () => {};
      stopWorker();
      window.clearTimeout(timer);
      nav.querySelectorAll("[data-live-slide]").forEach(frame => frame.remove());
      observer.disconnect(); size.disconnect(); theme.disconnect();
      colors.removeEventListener("change", themeChanged);
      unlisten();
      window.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("beforeinput", edited, true);
      document.removeEventListener("compositionstart", startComposition, true);
      document.removeEventListener("compositionend", endComposition, true);
    };
  }, [url, version, assetVersion, width, height, count]);

  return <nav className="page-rail slide-rail" aria-label={label} ref={rail}>
    <span ref={rendererHost} aria-hidden="true" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0, pointerEvents: "none" }} />
    {Array.from({ length: count }, (_, i) =>
      <button key={i} type="button" className={`page-thumb${i === deck.current ? " current" : ""}`} aria-label={slideLabel(i)}
        aria-current={i === deck.current ? "page" : undefined} onClick={() => onPick(i)}>
        <span className="page-thumb-sheet slide-thumb-sheet" style={{ height: Math.round(height * THUMB_WIDTH / width) }}>
          <span className="slide-thumb-holder" data-slide-index={i} />
        </span>
        <span className="page-thumb-no">{i + 1}</span>
      </button>)}
  </nav>;
}
