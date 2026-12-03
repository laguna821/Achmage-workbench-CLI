// Cache the HIG wallpaper at display resolution; resize bursts keep the current bitmap until the final size settles.
const size = () => ({ width: Math.round(Math.max(1, innerWidth) * Math.min(2, devicePixelRatio || 1)), height: Math.round(Math.max(1, innerHeight) * Math.min(2, devicePixelRatio || 1)) });
// Where the four blobs sit (fractions of the window) and their radius (fraction of the window's longer side).
const BLOBS: [number, number, number, string][] = [[0.08, 0.15, 0.58, "--fin-b1"], [0.2, 0.88, 0.52, "--fin-b2"], [0.96, 0.08, 0.62, "--fin-b3"], [0.76, 0.98, 0.52, "--fin-b4"]];
const WATCHED = ["data-finish", "data-finish-glass", "data-theme", "data-palette-light", "data-palette-dark"];

export function watchFinishBackdrop() {
  const root = document.documentElement;
  const flat = matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more)");
  let url = "";
  let published = "";
  let generation = 0;
  let encoding = false;
  let timer: number | undefined;
  const enabled = () => root.dataset.finish === "hig" && root.dataset.finishGlass !== "off" && !flat.matches;

  function invalidate(delay = 0) {
    generation++;
    window.clearTimeout(timer);
    if (!enabled()) {
      root.style.removeProperty("--fin-wallpaper-img");
      if (url) URL.revokeObjectURL(url);
      url = published = "";
      return;
    }
    timer = window.setTimeout(render, delay);
  }

  function render() {
    timer = undefined;
    if (encoding || !enabled() || !document.body) return;
    const { width, height } = size();
    const key = JSON.stringify([width, height, innerWidth, innerHeight, ...WATCHED.map(name => root.getAttribute(name))]);
    if (key === published) return;
    const probe = document.createElement("span");
    probe.style.display = "none";
    document.body.append(probe);
    const swatches = document.createElement("canvas");
    swatches.width = 1 + BLOBS.length;
    swatches.height = 1;
    const one = swatches.getContext("2d", { willReadFrequently: true });
    if (!one) { probe.remove(); return; }
    ["--fin-wall", ...BLOBS.map(blob => blob[3])].forEach((name, i) => {
      probe.style.color = `var(${name})`;
      one.fillStyle = "#000"; one.fillStyle = getComputedStyle(probe).color;
      one.fillRect(i, 0, 1, 1);
    });
    probe.remove();
    const colors = one.getImageData(0, 0, swatches.width, 1).data;
    const rgb = (i: number) => `${colors[i * 4]},${colors[i * 4 + 1]},${colors[i * 4 + 2]}`;
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const g = canvas.getContext("2d");
    if (!g) return;
    g.fillStyle = `rgb(${rgb(0)})`;
    g.fillRect(0, 0, width, height);
    const W = Math.max(1, innerWidth), H = Math.max(1, innerHeight);
    BLOBS.forEach(([x, y, radius], i) => {
      const reach = radius * Math.max(W, H) * 0.72;
      const rx = reach * width / W, ry = reach * height / H;
      g.save();
      g.translate(x * width, y * height);
      g.scale(1, ry / rx);
      const gradient = g.createRadialGradient(0, 0, 0, 0, 0, rx);
      gradient.addColorStop(0, `rgba(${rgb(i + 1)},0.9)`);
      gradient.addColorStop(1, `rgba(${rgb(i + 1)},0)`);
      g.fillStyle = gradient;
      g.fillRect(-rx, -rx, rx * 2, rx * 2);
      g.restore();
    });
    const mine = generation;
    encoding = true;
    canvas.toBlob(blob => {
      canvas.width = canvas.height = 0;
      encoding = false;
      if (!enabled()) return;
      if (mine !== generation) {
        if (timer === undefined) render();
        return;
      }
      if (!blob) return;
      const next = URL.createObjectURL(blob);
      root.style.setProperty("--fin-wallpaper-img", `url("${next}")`);
      if (url) URL.revokeObjectURL(url);
      url = next;
      published = key;
    }, "image/png");
  }
  new MutationObserver(() => invalidate()).observe(root, { attributes: true, attributeFilter: WATCHED });
  flat.addEventListener("change", () => invalidate());
  addEventListener("resize", () => invalidate(150));
  probeOnce(root);
  render();
}

/**
 * 그리기 (설정 › 화면, under HIG): <html data-finish-paint> = auto | full | light. 가볍게 (light) draws no soft or inset
 * shadows (hairline outlines instead); the backdrop, the glass and the lattice stay. Under 자동 a start-up check decides:
 * twelve frames that each repaint the whole window; a median over 24 ms per frame ⇒ 가볍게. The result is shown in the
 * settings (data-finish-probe, data-finish-lite) and written once to the gateway's own client log (POST /api/client-log →
 * <data folder>/client.log), so "is it heavy in the real shell?" can be read on this computer; nothing leaves it.
 */
let probed: { median: number; light: boolean } | null = null;
function applyPaint(root: HTMLElement) {
  const paint = root.dataset.finishPaint ?? "auto";
  const light = root.dataset.finish === "hig" && (paint === "light" || (paint === "auto" && Boolean(probed?.light)));
  if (light) root.dataset.finishLite = "1"; else delete root.dataset.finishLite;
}
function report(message: string) {
  const token = sessionStorage.getItem("workbench.token");
  if (!token) return;
  void fetch("/api/client-log", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ message }) }).catch(() => undefined);
}
function probeOnce(root: HTMLElement) {
  let running = false;
  applyPaint(root);
  const run = () => {
    applyPaint(root);
    if (running || probed || root.dataset.finish !== "hig" || (root.dataset.finishPaint ?? "auto") !== "auto") return;
    running = true;
    const gaps: number[] = [];
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      gaps.push(now - last); last = now; frame += 1;
      root.style.setProperty("--fin-probe", `${frame % 2}px`);
      if (frame < 14) { requestAnimationFrame(tick); return; }
      root.style.removeProperty("--fin-probe");
      const sorted = gaps.slice(2).sort((a, b) => a - b);
      const median = Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0);
      probed = { median, light: median > 24 };
      root.dataset.finishProbe = String(median);
      applyPaint(root);
      report(`finish paint check: ${median} ms per full repaint (12 frames, median) → ${probed.light ? "가볍게 (no soft or inset shadows)" : "전체 효과"} [그리기 자동, ${navigator.userAgent}]`);
    };
    requestAnimationFrame(tick);
  };
  // After the first paint settles; again whenever HIG or 그리기 changes.
  setTimeout(run, 1500);
  new MutationObserver(run).observe(root, { attributes: true, attributeFilter: ["data-finish", "data-finish-paint"] });
}

/** For 설정 › 화면's 그리기 line: what the check measured and chose (null: not measured yet). */
export type PaintState = { median: number | null; light: boolean };
let paintSnapshot: PaintState = { median: null, light: false };
const paintListeners = new Set<() => void>();
export function subscribePaint(listener: () => void) {
  paintListeners.add(listener);
  const observer = new MutationObserver(() => listener());
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-finish-probe", "data-finish-lite"] });
  return () => { paintListeners.delete(listener); observer.disconnect(); };
}
export function readPaint(): PaintState {
  const root = document.documentElement;
  const median = root.dataset.finishProbe ? Number(root.dataset.finishProbe) : null;
  const light = Boolean(root.dataset.finishLite);
  if (paintSnapshot.median !== median || paintSnapshot.light !== light) paintSnapshot = { median, light };
  return paintSnapshot;
}
/** The plain line under 그리기 (자동). */
export function paintLine(state: PaintState): string {
  if (state.median === null) return "화면을 그리는 속도를 재고 있습니다.";
  return state.light ? "이 컴퓨터는 화면을 그리는 속도가 느려 가볍게 그리고 있습니다(그림자를 뺐습니다)." : "전체 효과로 그리고 있습니다.";
}
