#!/usr/bin/env python3
"""0.6.2 (A1, A3, A4) in WebKitGTK, the engine the Linux app runs on, off screen with real GTK input.

A1, the conversation's focus ring: a real click in the conversation, a real key, the window left and come back to,
then another click — the conversation holds the focus and no ring is drawn. A real Tab into it: the ring. Each step
records what WebKit itself decides (:focus-visible) beside what is drawn (the outline): where :focus-visible holds
after a click, 0.6.1 drew the frame the owner saw (shown once, as 0.6.1 drew it, for the record).
A3/A4: a Codex and a Claude conversation of the stand-in engines ("[[marks]]"): a failed MCP call says why, a search
with no match is "결과 없음" (Claude Code does not call it a failure at all), a team step that waits is "기다리는 중",
a real error is "실패 · 종료 코드 2".
Runs the built UI and gateway on a temporary data folder with stand-in engines (nothing of the user's is touched).
Usage: python3 scripts/webkit-focus-ring-check.py [out-dir]   (after the web and host builds)
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid

out_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(tempfile.gettempdir(), "wb-webkit-focus-ring")
os.makedirs(out_dir, exist_ok=True)
repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
data_dir = tempfile.mkdtemp(prefix="workbench-webkit-focus-")


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


display = f":{free_port() % 1000 + 100}"
broadway = subprocess.Popen(["broadwayd", "--address", "127.0.0.1", "--port", str(free_port()), display], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.8)
for key in ("WAYLAND_DISPLAY", "DISPLAY"):
    os.environ.pop(key, None)
os.environ.update({"GDK_BACKEND": "broadway", "BROADWAY_DISPLAY": display, "WEBKIT_DISABLE_COMPOSITING_MODE": "1", "WEBKIT_DISABLE_DMABUF_RENDERER": "1"})

import gi  # noqa: E402

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

fixtures = os.path.join(repo, "scripts/fixtures")
host = subprocess.Popen(
    ["node", os.environ.get("WORKBENCH_CHECK_HOST") or "apps/host/dist/host.mjs"],
    cwd=repo,
    env={**os.environ, "WORKBENCH_DATA_DIR": data_dir, "WORKBENCH_HOST_ID": "fixture", "WORKBENCH_IEUM_BOOTSTRAP": "0", "WORKBENCH_VAULT_SUGGEST": "",
         "WORKBENCH_WEB_DIR": os.path.join(repo, "apps/web/dist"), "WORKBENCH_CODEX_BIN": os.path.join(fixtures, "fake-codex.mjs"), "WORKBENCH_CLAUDE_BIN": os.path.join(fixtures, "fake-claude.mjs"),
         "WORKBENCH_SECRET_BIN": os.path.join(fixtures, "fake-secret.mjs")},
    stdout=subprocess.PIPE,
    stderr=open(os.path.join(out_dir, "host.log"), "w"),
    text=True,
)
ready = None
for line in host.stdout:
    if line.startswith("WORKBENCH_READY "):
        ready = json.loads(line[len("WORKBENCH_READY "):])
        break
url, token = ready["url"], ready["token"]


def request(method, path, body=None):
    req = urllib.request.Request(url + path, method=method, data=None if body is None else json.dumps(body).encode(), headers={"authorization": f"Bearer {token}", "content-type": "application/json"})
    with urllib.request.urlopen(req) as response:
        text = response.read()
        return json.loads(text) if text else None


results = []


def check(name, passed, detail=""):
    results.append({"step": name, "ok": bool(passed), "detail": detail})
    print(("PASS " if passed else "FAIL ") + name + (f" — {detail}" if detail else ""), flush=True)


def set_prefs(patch):
    prefs = request("GET", "/api/snapshot")["prefs"]
    request("PUT", "/api/prefs", {"prefs": {**prefs, **patch}})


# ── a project with a Codex and a Claude conversation, each with the steps of "[[marks]]" ──
set_prefs({"onboarding": "done", "layoutScope": "global", "sidebar": True, "theme": "light", "finish": "classic"})
work = request("POST", "/api/works", {"title": "표시 확인", "cwd": None})
sessions = {}
for provider, label in (("codex", "Codex"), ("claude", "Claude")):
    session = request("POST", f"/api/works/{work['id']}/sessions", {"provider": provider})
    request("POST", f"/api/sessions/{session['id']}/messages", {"requestId": str(uuid.uuid4()), "text": f"[[marks]] {label} 표시를 확인해 줘"})
    sessions[provider] = session["id"]
for provider, session_id in sessions.items():
    end = time.time() + 60
    while time.time() < end and not any(item["kind"] == "turnEnd" for item in request("GET", f"/api/sessions/{session_id}/items")["items"]):
        time.sleep(0.3)

Gdk.Screen.get_default().set_resolution(96.0)
window = Gtk.OffscreenWindow()
window.set_default_size(1440, 900)
view = WebKit2.WebView()
view.get_settings().set_hardware_acceleration_policy(WebKit2.HardwareAccelerationPolicy.NEVER)
window.add(view)
window.show_all()
context = GLib.MainContext.default()


def pump(seconds):
    end = time.time() + seconds
    while time.time() < end:
        context.iteration(False)
        time.sleep(0.01)


def js(script):
    box = {}

    def finished(source, result):
        try:
            value = source.evaluate_javascript_finish(result)
            box["value"] = json.loads(value.to_string()) if value and not value.is_undefined() else None
        except Exception as error:  # noqa: BLE001
            box["value"] = {"error": str(error)}

    view.evaluate_javascript(f"JSON.stringify((() => {{ {script} }})())", -1, None, None, None, finished)
    while "value" not in box:
        context.iteration(True)
    return box["value"]


def until(test, timeout):
    end = time.time() + timeout
    while time.time() < end:
        value = test()
        if value:
            return value
        pump(0.2)
    return None


def snapshot(name):
    box = {}

    def saved(source, result):
        source.get_snapshot_finish(result).write_to_png(os.path.join(out_dir, name))
        box["done"] = True

    view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, saved)
    until(lambda: box.get("done"), 10)


# ── real input through GTK (not DOM events): what the app's window gets from the person ──
def activate(active):
    """The window becomes the active one (or another window does): the page gets or loses the focus."""
    if active:
        view.grab_focus()
    event = Gdk.Event.new(Gdk.EventType.FOCUS_CHANGE)
    event.focus_change.window = window.get_window()
    event.focus_change.send_event = 1
    event.focus_change.in_ = 1 if active else 0
    window.event(event)
    pump(0.3)


def click(x, y):
    pointer = Gdk.Display.get_default().get_default_seat().get_pointer()
    motion = Gdk.Event.new(Gdk.EventType.MOTION_NOTIFY)
    motion.motion.window = view.get_window()
    motion.motion.send_event = 1
    motion.motion.x, motion.motion.y = float(x), float(y)
    motion.motion.time = Gtk.get_current_event_time()
    motion.set_device(pointer)
    view.event(motion)
    pump(0.05)
    for kind in (Gdk.EventType.BUTTON_PRESS, Gdk.EventType.BUTTON_RELEASE):
        event = Gdk.Event.new(kind)
        event.button.window = view.get_window()
        event.button.send_event = 1
        event.button.x, event.button.y = float(x), float(y)
        event.button.button = 1
        event.button.time = Gtk.get_current_event_time()
        event.set_device(pointer)
        view.event(event)
        pump(0.05)
    pump(0.3)


def key(name):
    keyval = Gdk.keyval_from_name(name)
    keyboard = Gdk.Display.get_default().get_default_seat().get_keyboard()
    for kind in (Gdk.EventType.KEY_PRESS, Gdk.EventType.KEY_RELEASE):
        event = Gdk.Event.new(kind)
        event.key.window = view.get_window()
        event.key.send_event = 1
        event.key.keyval = keyval
        keys = Gdk.Keymap.get_for_display(Gdk.Display.get_default()).get_entries_for_keyval(keyval)
        event.key.hardware_keycode = keys[1][0].keycode if keys[0] else 0
        event.key.time = Gtk.get_current_event_time()
        event.set_device(keyboard)
        view.event(event)
        pump(0.05)
    pump(0.3)


# The conversation on screen (another one opened before stays in the page, hidden).
SHOWN = "const shown = () => [...document.querySelectorAll('.work-view .transcript')].find((t) => t.offsetParent !== null);"


def open_conversation(session_id, words):
    """Through the list column: the projects, the project, its conversation (DOM clicks: navigation only)."""
    script = SHOWN + f"""
      const transcript = shown();
      if (transcript && transcript.textContent.includes({json.dumps(words)}) && transcript.querySelector('.work-summary')) return true;
      const row = document.querySelector('.sidebar [data-row-id="{session_id}"]');
      if (row && row.offsetParent) {{ row.click(); return false; }}
      const project = document.querySelector('.sidebar [data-row-id="{work['id']}"][data-list-row]');
      if (project && project.offsetParent) {{ project.click(); return false; }}
      document.querySelector('.nav-rail [data-rail="projects"]')?.click();
      return false;
    """
    return until(lambda: js(script) is True, 30)


STATE = SHOWN + """
  const t = shown();
  const style = getComputedStyle(t);
  return { focused: document.activeElement === t, focusVisible: t.matches(':focus-visible'), mark: t.hasAttribute('data-pointer-focus'),
    ring: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0, hasFocus: document.hasFocus(), active: document.activeElement ? document.activeElement.className : null };
"""

try:
    view.load_uri(f"{url}/?token={token}")
    activate(True)
    check("WebKitGTK: the app opens", until(lambda: js("return Boolean(document.querySelector('.nav-rail [data-rail=\"projects\"]'))") is True, 90))
    check("WebKitGTK: the Codex conversation is open", open_conversation(sessions["codex"], "Codex 표시를 확인해 줘"))
    pump(0.5)

    # ── A1: what WebKit decides (:focus-visible) after each real input, and what is drawn ──
    spot = js(SHOWN + """
      const t = shown();
      const text = [...t.querySelectorAll('.markdown p')].at(-1) || t.querySelector('.markdown');
      text.scrollIntoView({ block: 'center' });
      const box = text.getBoundingClientRect();
      return { x: Math.round(box.left + Math.min(60, box.width / 2)), y: Math.round(box.top + box.height / 2) };
    """)
    states = {}
    click(spot["x"], spot["y"])
    states["click"] = js(STATE)
    activate(False)
    states["window left"] = js(STATE)
    activate(True)
    states["window back (nothing pressed)"] = js(STATE)
    click(spot["x"], spot["y"])
    states["click after coming back"] = js(STATE)
    # A modifier alone, as the page gets it from a window switch with Alt+Tab or the Super key (the compositor keeps the rest).
    key("Alt_L")
    states["Alt alone after the click"] = js(STATE)
    key("Super_L")
    states["Super alone after the click"] = js(STATE)
    key("Down")
    states["a key (↓) after the click"] = js(STATE)
    activate(False)
    activate(True)
    states["window back after the key"] = js(STATE)
    click(spot["x"], spot["y"])
    states["click again"] = js(STATE)
    for step, state in states.items():
        print(f"A1 {step}: {json.dumps(state, ensure_ascii=False)}", flush=True)
    held = {step: state for step, state in states.items() if step != "window left"}
    check("A1: after a click — and a key, another window and back, another click — the conversation holds the focus without a ring",
          all(state["focused"] and not state["ring"] for state in held.values()), json.dumps({step: {"focusVisible": state["focusVisible"], "ring": state["ring"]} for step, state in states.items()}, ensure_ascii=False))
    check("A1: leaving the window keeps the mark (WebKit took the page's focus away)", states["window left"]["mark"] and states["window back (nothing pressed)"]["mark"])
    snapshot("a1-click-no-ring.png")
    # Where WebKit itself counts the focus as visible after these steps, 0.6.1 drew the frame: shown once, as it drew it.
    visible = [step for step, state in held.items() if state["focusVisible"]]
    print(f"A1 WebKit counts the clicked conversation's focus as visible after: {visible or 'nothing'}", flush=True)
    if visible:
        js(SHOWN + "shown().removeAttribute('data-pointer-focus'); return true")
        pump(0.2)
        before = js(STATE)
        snapshot("a1-as-0.6.1-drew-it.png")
        print(f"A1 0.6.1 drew: {json.dumps(before, ensure_ascii=False)}", flush=True)
        js(SHOWN + "shown().setAttribute('data-pointer-focus', ''); return true")
        pump(0.2)

    # Tab from the focusable thing just before the conversation (the head's last key): the ring.
    previous = js(SHOWN + """
      const t = shown();
      const all = [...document.querySelectorAll('button, a[href], input, textarea, select, [tabindex]')]
        .filter((e) => e.tabIndex >= 0 && !e.disabled && e.offsetParent !== null && !e.closest('[inert]'));
      const before = all[all.indexOf(t) - 1];
      before?.focus();
      return before ? (before.getAttribute('aria-label') || before.className) : null;
    """)
    key("Tab")
    tabbed = js(STATE)
    print(f"A1 Tab (from {previous}): {json.dumps(tabbed, ensure_ascii=False)}", flush=True)
    check("A1: reached with Tab, the conversation shows its ring", tabbed["focused"] and tabbed["ring"] and not tabbed["mark"], json.dumps(tabbed, ensure_ascii=False))
    snapshot("a1-tab-ring.png")

    # ── A3/A4: the steps of each engine, "실행 상세" opened and the MCP call's answer shown ──
    ROWS = SHOWN + """
      const block = [...shown().querySelectorAll('.work-summary')].at(-1);
      if (block.getAttribute('aria-expanded') !== 'true') block.click();
      return true;
    """
    SHOW_MCP = SHOWN + """
      const row = [...shown().querySelectorAll('.tool-row')].find((r) => r.textContent.includes('research_record'));
      const head = row.querySelector('.tool-row-head');
      if (head.getAttribute('aria-expanded') !== 'true') head.click();
      row.closest('.work-block').scrollIntoView({ block: 'center' });
      return true;
    """
    READ = SHOWN + """
      return [...shown().querySelectorAll('.tool-row')].map((r) => ({ title: r.querySelector('.tool-title').textContent, status: r.className.replace('tool-row ', ''),
        word: r.querySelector('.tool-status').textContent || (r.querySelector('.tool-status svg') ? '✓' : ''), output: r.querySelector('.tool-output')?.textContent ?? null,
        color: getComputedStyle(r.querySelector('.tool-status')).color }));
    """

    def show(provider, label, shot):
        open_conversation(sessions[provider], f"{label} 표시를 확인해 줘")
        js(ROWS)
        pump(0.3)
        js(SHOW_MCP)
        # No focus anywhere in these pictures (the Tab above, a key the app focused on load): the rows only.
        js("document.activeElement?.blur(); return true")
        pump(0.5)
        rows = js(READ)
        snapshot(shot)
        return rows

    codex_rows = show("codex", "Codex", "a3-a4-codex-light.png")
    print("A4 Codex rows: " + json.dumps(codex_rows, ensure_ascii=False), flush=True)
    by = lambda rows, part: next((row for row in rows if part in row["title"]), None)  # noqa: E731
    mcp = by(codex_rows, "research_record")
    check("A3: Codex — the failed MCP call shows its reason", mcp and mcp["word"] == "실패" and "Unknown research request fields: tags" in (mcp["output"] or ""), json.dumps(mcp, ensure_ascii=False))
    none, waiting, error = by(codex_rows, "없는 말"), by(codex_rows, "workbench-team"), by(codex_rows, "'('")
    check("A4: Codex — no results, waiting and a real error read differently", none and none["word"] == "결과 없음" and waiting and waiting["word"] == "기다리는 중" and error and error["word"] == "실패 · 종료 코드 2",
          json.dumps([none, waiting, error], ensure_ascii=False))
    check("A4: Codex — only the real error is in the danger colour", none["color"] == waiting["color"] and error["color"] != none["color"], f"{none['color']} / {waiting['color']} / {error['color']}")

    claude_rows = show("claude", "Claude", "a3-a4-claude-light.png")
    print("A4 Claude rows: " + json.dumps(claude_rows, ensure_ascii=False), flush=True)
    mcp = by(claude_rows, "research_record")
    check("A3: Claude — the failed MCP call shows its reason (as before)", mcp and "Unknown research request fields: tags" in (mcp["output"] or ""), json.dumps(mcp, ensure_ascii=False))
    none, waiting, error = by(claude_rows, "없는 말"), by(claude_rows, "workbench-team"), by(claude_rows, "'('")
    check("A4: Claude — a search with no match is done (Claude Code's own reading), waiting is quiet, a real error says its exit code",
          none and none["word"] == "✓" and waiting and waiting["word"] == "기다리는 중" and error and error["word"] == "실패 · 종료 코드 2", json.dumps([none, waiting, error], ensure_ascii=False))

    # The same rows in the dark theme and in the HIG finish.
    for prefs, shot in (({"theme": "dark", "finish": "classic"}, "a4-codex-dark.png"), ({"theme": "light", "finish": "hig"}, "a4-codex-hig-light.png"), ({"theme": "dark", "finish": "hig"}, "a4-codex-hig-dark.png")):
        set_prefs(prefs)
        view.reload()
        pump(1.0)
        rows = show("codex", "Codex", shot)
        words = [row["word"] for row in rows]
        check(f"A4: {shot[:-4]} — the same words", words == [row["word"] for row in codex_rows], json.dumps(words, ensure_ascii=False))
except Exception as error:  # noqa: BLE001
    check("실행", False, str(error).splitlines()[0] if str(error) else repr(error))
    try:
        snapshot("webkit-focus-ring-failure.png")
    except Exception:  # noqa: BLE001
        pass
finally:
    host.terminate()
    host.wait(timeout=30)
    broadway.terminate()
    broadway.wait(timeout=10)
    shutil.rmtree(data_dir, ignore_errors=True)

with open(os.path.join(out_dir, "webkit-focus-ring-results.json"), "w") as handle:
    json.dump({"results": results}, handle, ensure_ascii=False, indent=2)
failed = [entry for entry in results if not entry["ok"]]
print(f"{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)
