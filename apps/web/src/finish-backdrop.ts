// HIG 유리's backdrop, painted ONCE into a small bitmap (finish-058, round 6).
// Four radial gradients evaluated by the engine on every repaint cost a software-painted WebKitGTK ~4× the frame time
// (the work sheet's scroll repaints walk the window's background). The same picture as a 320×200 bitmap, scaled to the
// window, is a blit. Painted on start and whenever the finish, the theme or the skin changes; the colours are the
// skin's own (--fin-wall, --fin-b1…4, resolved by the engine). Nothing happens unless <html data-finish="hig">.
// Painted at the window's own device-pixel size (measured: a 320×200 bitmap stretched to the window still cost a scaled
// blit per repaint, 60 ms a scroll frame in software WebKitGTK; at 1:1 it is a plain copy).
const size = () => ({ width: Math.round(Math.max(1, innerWidth) * Math.min(2, devicePixelRatio || 1)), height: Math.round(Math.max(1, innerHeight) * Math.min(2, devicePixelRatio || 1)) });
// Where the four blobs sit (fractions of the window) and their radius (fraction of the window's longer side).
const BLOBS: [number, number, number, string][] = [[0.08, 0.15, 0.58, "--fin-b1"], [0.2, 0.88, 0.52, "--fin-b2"], [0.96, 0.08, 0.62, "--fin-b3"], [0.76, 0.98, 0.52, "--fin-b4"]];
const WATCHED = ["data-finish", "data-finish-glass", "data-theme", "data-palette-light", "data-palette-dark"];

export function watchFinishBackdrop() {
  const root = document.documentElement;
  let last = "";
  let url = "";
  // Each render has a number; a bitmap that arrives after a newer render started is dropped (toBlob is asynchronous:
  // a light render's late bitmap must not land on a dark window).
  let generation = 0;
  const clear = () => { generation += 1; if (!url) return; root.style.removeProperty("--fin-wallpaper-img"); URL.revokeObjectURL(url); url = ""; last = ""; };
  const render = () => {
    if (root.dataset.finish !== "hig" || !document.body) { clear(); return; }
    // The engine resolves the skin's colours (color-mix, relative colours) into sRGB bytes on a 1×1 canvas.
    const probe = document.createElement("span");
    probe.style.display = "none";
    document.body.append(probe);
    const one = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgb = (name: string) => {
      probe.style.color = `var(${name})`;
      one.clearRect(0, 0, 1, 1); one.fillStyle = "#000"; one.fillStyle = getComputedStyle(probe).color; one.fillRect(0, 0, 1, 1);
      const [r, g, b] = one.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!] as const;
    };
    const wall = rgb("--fin-wall");
    const blobs = BLOBS.map(([x, y, radius, name]) => ({ x, y, radius, color: rgb(name) }));
    probe.remove();
    const key = JSON.stringify([wall, blobs.map((blob) => blob.color), innerWidth, innerHeight, devicePixelRatio]);
    if (key === last) return;
    last = key;
    const SIZE = size();
    const canvas = document.createElement("canvas");
    canvas.width = SIZE.width; canvas.height = SIZE.height;
    const g = canvas.getContext("2d")!;
    g.fillStyle = `rgb(${wall.join(",")})`;
    g.fillRect(0, 0, SIZE.width, SIZE.height);
    // A blob is round in the WINDOW (radius = a share of its longer side; the colour fades out at 72 %, as the CSS
    // gradients did); the bitmap is stretched to the window, so in the bitmap it is an ellipse.
    const W = Math.max(1, innerWidth), H = Math.max(1, innerHeight);
    for (const blob of blobs) {
      const reach = blob.radius * Math.max(W, H) * 0.72;
      const rx = reach * SIZE.width / W, ry = reach * SIZE.height / H;
      const [cr, cg, cb] = blob.color;
      g.save();
      g.translate(blob.x * SIZE.width, blob.y * SIZE.height);
      g.scale(1, ry / rx);
      const gradient = g.createRadialGradient(0, 0, 0, 0, 0, rx);
      gradient.addColorStop(0, `rgba(${cr},${cg},${cb},0.9)`);
      gradient.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
      g.fillStyle = gradient;
      g.fillRect(-rx, -rx, rx * 2, rx * 2);
      g.restore();
    }
    const mine = ++generation;
    canvas.toBlob((blob) => {
      if (!blob || mine !== generation || root.dataset.finish !== "hig") return;
      const next = URL.createObjectURL(blob);
      root.style.setProperty("--fin-wallpaper-img", `url("${next}")`);
      if (url) URL.revokeObjectURL(url);
      url = next;
    }, "image/png");
  };
  new MutationObserver(render).observe(root, { attributes: true, attributeFilter: WATCHED });
  probeOnce(root);
  let resize = 0;
  addEventListener("resize", () => { cancelAnimationFrame(resize); resize = requestAnimationFrame(render); });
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
