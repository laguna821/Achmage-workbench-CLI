#!/usr/bin/env python3
"""Finish prototype: the same cost measurements as scripts/finish-check.ts, in WebKitGTK (the Linux app's engine), off
screen on a private Broadway display, software rendering (HardwareAccelerationPolicy.NEVER, compositing off — the
harness every webkit- rig here uses; the worst case for a blur). Same gateway, same data, same in-page scripts.

Usage: python3 scripts/webkit-finish-measure.py <scenario.json>   (written by finish-check.ts --webkit)
Prints one JSON line per mode: WEBKIT {mode, ...}.
"""
import json
import os
import socket
import subprocess
import sys
import time

scenario = json.load(open(sys.argv[1]))


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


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

Gdk.Screen.get_default().set_resolution(96.0)
context = GLib.MainContext.default()


def pss_kib(pid):
    try:
        with open(f"/proc/{pid}/smaps_rollup") as handle:
            for line in handle:
                if line.startswith("Pss:"):
                    return int(line.split()[1])
    except OSError:
        return 0
    return 0


def web_processes():
    me = os.getpid()
    found = []
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            with open(f"/proc/{entry}/stat") as handle:
                parent = int(handle.read().rsplit(")", 1)[1].split()[1])
            with open(f"/proc/{entry}/comm") as handle:
                name = handle.read().strip()
        except OSError:
            continue
        if parent == me and name.startswith("WebKitWeb"):
            found.append(int(entry))
    return found


def pump(seconds):
    end = time.time() + seconds
    while time.time() < end:
        context.iteration(False)
        time.sleep(0.005)


def set_prefs(patch):
    import urllib.request
    head = {"authorization": f"Bearer {scenario['token']}", "content-type": "application/json"}
    with urllib.request.urlopen(urllib.request.Request(scenario["base"] + "/api/snapshot", headers=head)) as response:
        prefs = json.loads(response.read()).get("prefs", {})
    prefs.update(patch)
    urllib.request.urlopen(urllib.request.Request(scenario["base"] + "/api/prefs", method="PUT", data=json.dumps({"prefs": prefs}).encode(), headers=head)).read()


def run(mode):
    # The app applies 설정 › 화면 › 마감 from the stored preferences: the mode is a preference (the attribute alone is undone).
    if scenario.get("token"):
        set_prefs({"finish": "classic" if mode == "off" else "hig", "reduceTransparency": mode.endswith("-solid"), "finishPaint": "full" if mode == "hig-full" else "light" if mode == "hig-light" else "auto"})
    window = Gtk.OffscreenWindow()
    window.set_default_size(1440, 900)
    view = WebKit2.WebView()
    view.get_settings().set_hardware_acceleration_policy(WebKit2.HardwareAccelerationPolicy.NEVER)
    if mode != "off":
        solid = "true" if mode.endswith("-solid") else "false"
        bold = "true" if mode.startswith("glass") else "false"
        script = "(() => { const apply = () => { const r = document.documentElement; if (!r) return false; r.dataset.finish = 'hig'; if (%s) r.dataset.finishLevel = 'glass'; if (%s) r.dataset.finishGlass = 'off'; return true; }; if (!apply()) new MutationObserver((_, o) => { if (apply()) o.disconnect(); }).observe(document, { childList: true }); })();" % (bold, solid)
        view.get_user_content_manager().add_script(WebKit2.UserScript(script, WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    # FINISH_EXTRA_CSS (finish-check.ts): a diagnostic stylesheet on top, to find what a cost comes from.
    if scenario.get("extraCss"):
        view.get_user_content_manager().add_style_sheet(WebKit2.UserStyleSheet(scenario["extraCss"], WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserStyleLevel.AUTHOR, None, None))
    window.add(view)
    window.show_all()

    def js(body):
        box = {}

        def finished(source, result):
            try:
                value = source.evaluate_javascript_finish(result)
                box["value"] = json.loads(value.to_string()) if value and not value.is_undefined() else None
            except Exception as error:  # noqa: BLE001
                box["value"] = {"error": str(error)}

        view.evaluate_javascript(f"JSON.stringify((() => {{ {scenario['helpers']}; {body} }})())", -1, None, None, None, finished)
        while "value" not in box:
            context.iteration(True)
        return box["value"]

    def until(expression, timeout=30):
        end = time.time() + timeout
        while time.time() < end:
            if js(f"return Boolean({expression})") is True:
                return True
            pump(0.15)
        return False

    def run_async(body, timeout=120):
        js(f"window.__fin = null; ({body}).then((value) => {{ window.__fin = value; }}); return true;")
        end = time.time() + timeout
        while time.time() < end:
            value = js("return window.__fin")
            if value is not None:
                return value
            pump(0.05)
        return None

    view.load_uri(scenario["url"])
    until("__f.q('.nav-rail') && __f.q('.work-view, .start-view')", 60)
    for session in scenario["sessions"]:
        until(f"__f.reveal({json.dumps(session)})", 40)
        js(f"return __f.click('.sidebar [data-row-id=\"{session}\"]')")
        until("__f.q('.work-view .transcript')", 30)
    pump(2.5)
    result = {"mode": mode, "probe": js("return document.documentElement.dataset.finishProbe || null"), "lite": js("return Boolean(document.documentElement.dataset.finishLite)")}
    result["switch"] = run_async(scenario["switchJs"])
    result["scroll"] = run_async(scenario["scrollJs"])
    js("return __f.click('.topbar-right button', '화면 배치')")
    result["menuOpen"] = until("__f.floating() > 0", 5)
    result["glass"] = len(js("return __f.blurred()") or [])
    result["scrollUnder"] = run_async(scenario["scrollJs"])
    result["stillOpen"] = js("return __f.floating() > 0")
    # The open menu over the transcript, as WebKitGTK paints it (does the material render here at all?).
    if scenario.get("shotDir"):
        js("const s = [...document.querySelectorAll('.work-view *')].find((e) => e.getClientRects().length && e.scrollHeight > e.clientHeight + 200 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)); if (s) s.scrollTop = 260; return true;")
        pump(0.6)
        done = {}

        def saved(source, res):
            source.get_snapshot_finish(res).write_to_png(os.path.join(scenario["shotDir"], f"webkit-{mode}-menu.png"))
            done["ok"] = True

        view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, saved)
        while "ok" not in done:
            context.iteration(True)
    pump(1.0)
    result["pssMB"] = round(sum(pss_kib(pid) for pid in web_processes()) / 1024)
    result["nodes"] = js("return document.getElementsByTagName('*').length")
    window.destroy()
    pump(1.5)
    return result


try:
    for mode in scenario["modes"]:
        print("WEBKIT " + json.dumps(run(mode)), flush=True)
finally:
    broadway.terminate()
