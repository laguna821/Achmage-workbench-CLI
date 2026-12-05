// The wallpaper is CSS. In automatic mode sample real scrolling once, without altering the frame.
const SAMPLE_FRAMES = 12;
const LITE_ABOVE_MS = 24;
type PaintState = { median: number | null; light: boolean };
let snapshot: PaintState = { median: null, light: false };

export function watchFinishPaint() {
  const root = document.documentElement;
  let measuring = false;
  const auto = () => root.dataset.finish === "hig" && root.dataset.finishPaint === "auto";
  const apply = () => {
    const light = root.dataset.finish === "hig" &&
      (root.dataset.finishPaint === "light" || (auto() && Number(root.dataset.finishProbe ?? 0) > LITE_ABOVE_MS));
    root.toggleAttribute("data-finish-lite", light);
  };
  apply();
  new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ["data-finish", "data-finish-paint"] });

  const sample = (event: WheelEvent) => {
    if (measuring || !auto() || !event.isTrusted || document.hidden || !(event.target instanceof Element) || !event.target.closest(".body")) return;
    measuring = true;
    const gaps: number[] = [];
    let previous: number | undefined;
    const frame = (now: number) => {
      if (!auto() || document.hidden) { measuring = false; return; }
      if (previous !== undefined) gaps.push(now - previous);
      previous = now;
      if (gaps.length < SAMPLE_FRAMES) { requestAnimationFrame(frame); return; }
      gaps.sort((a, b) => a - b);
      root.dataset.finishProbe = String(Math.round(gaps[SAMPLE_FRAMES / 2]!));
      apply();
      window.removeEventListener("wheel", sample);
    };
    requestAnimationFrame(frame);
  };
  window.addEventListener("wheel", sample, { passive: true });
}

export function subscribePaint(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-finish-probe", "data-finish-lite"] });
  return () => observer.disconnect();
}

export function readPaint(): PaintState {
  const root = document.documentElement;
  const median = root.dataset.finishProbe ? Number(root.dataset.finishProbe) : null;
  const light = root.hasAttribute("data-finish-lite");
  if (snapshot.median !== median || snapshot.light !== light) snapshot = { median, light };
  return snapshot;
}

export function paintLine(state: PaintState): string {
  if (state.median === null) return "스크롤할 때 화면 움직임을 살피고 효과를 조절합니다.";
  return state.light ? "스크롤을 가볍게 하려고 그림자를 줄였습니다." : "전체 효과로 그리고 있습니다.";
}
