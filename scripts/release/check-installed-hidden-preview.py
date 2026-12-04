"""Exercise the installed desktop's project browser using an offline animated document."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import secrets
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request

from PIL import Image

DECK = """<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Capture fixture</title><style>
html{background:rgb(24,68,108)}@media(max-width:500px){html{background:rgb(204,69,15)}}
body::after{content:"";position:fixed;right:8px;bottom:8px;width:24px;height:24px;background:rgb(16,236,66)}
@keyframes drift{from{transform:translate3d(0,0,0)}to{transform:translate3d(16px,0,0)}}
.shape{position:fixed;top:10px;left:10px;width:100px;height:100px;background:linear-gradient(red,blue);will-change:transform;animation:drift 1s linear infinite alternate}
.glass{position:fixed;top:16px;left:18px;width:80px;height:80px;backdrop-filter:blur(4px);background:rgba(255,255,255,.2)}
</style><h1>Temporary capture fixture</h1><div class="shape"></div><div class="glass"></div>
<div style="position:fixed;left:12px;bottom:12px">
  <select aria-label="Display mode"><option value="read">Read</option><option value="fit">Fit</option></select>
  <output id="position">Slide 10 of 15</output><output id="mode">Reading</output>
</div><script>
let slide = 10;
document.querySelector('select').onchange = event => {
  document.getElementById('mode').textContent = event.target.value === 'fit' ? 'Fitted' : 'Reading';
};
addEventListener('keydown', event => {
  if (event.key === 'ArrowRight') slide++;
  else if (event.key === 'ArrowLeft') slide--;
  else if (event.key === 't') { document.getElementById('mode').textContent = 'Theme changed'; return; }
  else if (event.key === '3') { document.getElementById('mode').textContent = 'Digit received'; return; }
  else return;
  document.getElementById('position').textContent = 'Slide ' + slide + ' of 15';
  location.hash = String(slide);
});
</script>"""


def check(binary, out, expected_version):
    if not (os.environ.get("GITHUB_ACTIONS") == "true" or os.environ.get("WB_IN_SCOPE") == "1"):
        raise RuntimeError("Run only on a disposable runner or inside Workbench's isolated test scope")
    binary = binary.resolve(strict=True)
    out.mkdir(parents=True, exist_ok=True)
    report = {"platform": platform.platform(), "architecture": platform.machine(),
              "fixtureSha256": hashlib.sha256(DECK.encode()).hexdigest(), "steps": []}

    def save():
        (out / "result.json").write_text(json.dumps(report, indent=2), encoding="utf-8")

    def step(name, **details):
        report["steps"].append(dict(name=name, **details))
        save()

    with tempfile.TemporaryDirectory(prefix="wb-native-capture-", ignore_cleanup_errors=True) as tmp:
        root = Path(tmp)
        data, project = root / "gateway", root / "project"
        data.mkdir(mode=0o700)
        project.mkdir()
        (project / "index.html").write_text(DECK, encoding="utf-8")
        token = secrets.token_hex(32)
        env = {k: v for k, v in os.environ.items() if not k.startswith("WORKBENCH_") and k not in ("GH_TOKEN", "GITHUB_TOKEN")}
        env.update(WORKBENCH_DATA_DIR=str(data), WORKBENCH_HOST_MODE="shell", WORKBENCH_TOKEN=token,
                   WORKBENCH_IEUM_BOOTSTRAP="0", WORKBENCH_VAULT_SUGGEST="", DISABLE_AUTOUPDATER="1",
                   WEBVIEW2_USER_DATA_FOLDER=str(root / "webview2"), XDG_DATA_HOME=str(root / "xdg-data"),
                   XDG_CONFIG_HOME=str(root / "xdg-config"), XDG_CACHE_HOME=str(root / "xdg-cache"))
        for key in ("XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"):
            Path(env[key]).mkdir()
        http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with (root / "desktop.log").open("wb") as log:
            child = subprocess.Popen([str(binary)], env=env, stdin=subprocess.DEVNULL, stdout=log,
                                     stderr=log, start_new_session=os.name != "nt")
        try:
            def until(fn, label, seconds=45):
                end = time.monotonic() + seconds
                while time.monotonic() < end:
                    if child.poll() is not None:
                        raise RuntimeError(f"Desktop exited while waiting for {label}")
                    try:
                        value = fn()
                        if value:
                            return value
                    except (OSError, ValueError):
                        pass
                    time.sleep(.2)
                raise RuntimeError(f"Timed out waiting for {label}")

            port = until(lambda: int((data / "port").read_text().strip()), "gateway")
            if not 0 < port < 65536:
                raise ValueError("Invalid gateway port")

            def api(path, method="GET", body=None):
                req = urllib.request.Request(f"http://127.0.0.1:{port}" + path, method=method,
                    data=json.dumps(body).encode() if body is not None else None,
                    headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
                with http.open(req, timeout=8) as response:
                    return json.load(response)

            snapshot = until(lambda: api("/api/snapshot"), "isolated gateway API")
            version = api("/api/host/app-update")["installed"]
            if version != expected_version or snapshot["works"]:
                raise RuntimeError(f"Expected {expected_version} and an empty profile; found {version} with {len(snapshot['works'])} projects")
            step("empty installed app", version=version)
            work = api("/api/works", "POST", {"title":"Synthetic capture", "cwd":str(project), "folderId":None})
            session = api(f"/api/works/{work['id']}/sessions", "POST",
                          {"provider":"codex", "browser":True, "workspaceId":work["defaultWorkspaceId"]})
            api(f"/api/sessions/{session['id']}", "PATCH", {"access":"full", "browser":True})
            name = "wb-" + session["id"].replace("-", "")[:12].lower()
            wrapper = data / "agent-browser" / "bin" / "playwright-cli.mjs"
            until(lambda: wrapper.is_file() and (data / "agent-browser" / "spool" / name).is_dir(), "agent browser wrapper")

            def cli(*args):
                proc = subprocess.Popen(["node", str(wrapper), "-s=" + name, *args], cwd=project, env=env,
                                        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                end = time.monotonic() + 50
                while proc.poll() is None and child.poll() is None and time.monotonic() < end:
                    time.sleep(.05)
                if proc.poll() is None:
                    proc.kill()
                text = proc.communicate(timeout=4)[0].decode("utf-8", errors="replace")
                if child.poll() is not None:
                    raise RuntimeError(f"Desktop exited during {args[0]}")
                if proc.returncode:
                    redacted = re.sub(r"https?://\S+|[A-Za-z0-9_-]{32,}", "[redacted]", text)
                    raise RuntimeError(f"{args[0]}: {redacted[:300]}")
                return text

            deadline = time.monotonic() + 45
            while True:
                try:
                    first = cli("project-preview", "index.html")
                    break
                except RuntimeError as err:
                    # Retry only a pre-dispatch refusal while the desktop is registering.
                    if "데스크톱 앱에 연결해 주세요" not in str(err) or api("/api/browser/pages")["pages"] or time.monotonic() >= deadline:
                        raise
                    time.sleep(.5)
            if "Temporary capture fixture" not in first:
                raise RuntimeError("Missing initial document")
            step("agent opened unseen synthetic project tab")
            control = re.search(r"\[(e\d+)\] select ", cli("snapshot"))
            if not control:
                raise RuntimeError("Missing display control in the actual webview")
            cli("select", control[1], "fit")
            if "Fitted" not in cli("snapshot"):
                raise RuntimeError("Selection did not reach the page")
            for key, label in (("3", "Digit received"), ("t", "Theme changed")):
                cli("press", key)
                if label not in cli("snapshot"):
                    raise RuntimeError("Member key did not reach the page handler: " + key)
            cli("press", "ArrowRight")
            until(lambda: any(p.get("url", "").endswith("#11") for p in api("/api/browser/pages")["pages"]), "slide 11")
            cli("press", "ArrowLeft")
            if "Slide 10 of 15" not in cli("snapshot"):
                raise RuntimeError("Consecutive arrows did not return to slide 10")
            step("native selection, digit, letter and consecutive arrows", slides=[10, 11, 10])
            for width, height, rgb in ((1280,720,(24,68,108)), (390,844,(204,69,15)), (1280,720,(24,68,108))):
                step("request capture", width=width, height=height)
                raw = cli("screenshot", str(width), str(height))
                match = re.search(r"\[Screenshot\]\((.*\.png)\)", raw)
                if not match:
                    raise RuntimeError("Missing screenshot receipt")
                png = Path(match[1]).resolve(strict=True)
                if not png.is_relative_to(data.resolve()):
                    raise RuntimeError("Screenshot outside the temporary data directory")
                with Image.open(png) as decoded:
                    image = decoded.convert("RGB")
                    center = image.getpixel((width // 2, height // 2))
                    corner = image.getpixel((width - 16, height - 16))
                    colors = len(set(image.crop((5, 5, 140, 120)).resize((32, 32)).getdata()))
                    if image.size != (width, height) or center != rgb or corner != (16, 236, 66) or colors < 8:
                        raise RuntimeError(f"Unexpected rendered image {image.size}, center {center}, corner {corner}, {colors} colors")
                step("verified pixels", width=width, height=height, center=center, corner=corner, colorsInArtwork=colors)
            if "Temporary capture fixture" not in cli("snapshot") or len(api("/api/snapshot")["works"]) != 1:
                raise RuntimeError("Same tab or gateway unavailable after third capture")
            step("same document and gateway respond after third capture")
            report["passed"] = True
        except Exception as exc:
            report.update(passed=False, error=str(exc)[:400])
        finally:
            report["exitBeforeCleanup"] = child.poll()
            if os.name == "nt":
                if child.poll() is None:
                    subprocess.run(["taskkill", "/PID", str(child.pid), "/T", "/F"], capture_output=True, timeout=10)
            else:
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
            try:
                child.wait(timeout=7)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
            logs = (root / "desktop.log").read_text(encoding="utf-8", errors="replace")
            report["nativeGLFatal"] = "GDK is not able to create a GL context" in logs
            if report["exitBeforeCleanup"] is not None or report["nativeGLFatal"]:
                report["passed"] = False
            save()
    return report.get("passed", False)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("binary", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("--expected-version", default=json.loads((Path(__file__).resolve().parents[2] / "package.json").read_text(encoding="utf-8"))["version"])
    args = p.parse_args()
    sys.exit(0 if check(args.binary, args.out, args.expected_version) else 1)
