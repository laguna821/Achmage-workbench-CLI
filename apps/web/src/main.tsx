// First: the rest of the app needs crypto.randomUUID while its modules load (plain http has none).
import "./secure-context.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConnectedWorkbench } from "./ConnectedWorkbench.tsx";
import { readToken } from "./api.ts";
import { applyFirstPaintTheme } from "./theme.ts";
// The one token source first (Hallmark U1), the kit's controls, the Floor's base rules, then the app's rules.
import "./styles/tokens.css";
import "./vendor/hig-kit/kit.css";
import "./styles/base.css";
import "./styles.css";
import "./styles/foundation.css";
import "./styles/hig-shell.css";
import "./styles/hig-entry.css";
import "./styles/hig-workspace.css";
import "./styles/hig-chat.css";
import "./styles/chat-note.css";
import "./styles/motion.css";
// Last: the control family (Hallmark U2) paints every key, row, tab, item, chip, card and field.
import "./styles/controls.css";
// HIG 마감 (unit G): inert unless <html data-finish="hig"> (설정 › 화면 › 마감).
import "./styles/finish-hig.css";
import "./styles/hig-palettes.css";
import "./styles/hig-concept.css";
import "./styles/folding-sidebar.css";
import { watchFinishPaint } from "./finish-backdrop.ts";

readToken();
applyFirstPaintTheme();
watchFinishPaint();

// Report UI errors to the local gateway log so failures in the desktop webview are visible.
function report(message: string) {
  const token = sessionStorage.getItem("workbench.token");
  if (!token) return;
  void fetch("/api/client-log", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ message }),
  }).catch(() => undefined);
}
window.addEventListener("error", (event) => report(`error: ${event.message} @ ${event.filename}:${event.lineno}`));
window.addEventListener("unhandledrejection", (event) => report(`unhandled: ${String(event.reason?.stack ?? event.reason)}`));
report(`ui started: ${navigator.userAgent} secure=${window.isSecureContext} uuid=${typeof crypto.randomUUID}`);

if (new URLSearchParams(location.search).has("office-cli")) {
  void import("./office-cli.ts").then(module => module.runOfficeCli());
} else createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ConnectedWorkbench />
  </StrictMode>,
);
