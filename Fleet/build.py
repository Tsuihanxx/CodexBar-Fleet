"""Build separate desktop bundles on a Mac, without touching any user profile."""
from pathlib import Path
import hashlib
import json
import shutil
import subprocess
import sys

SOURCE = Path(__file__).resolve().parent
ROOT = SOURCE.parent
OUT = ROOT / ".build" / "fleet"
VERSION = json.loads((SOURCE / "package.json").read_text())["version"]
ELECTRON = "45.8.0"
HASHES = {
    "win32-x64": "5fb3a836730c6252f53240e0ba40d0d4bfad652760e8c2975331f4d3329aa025",
}
FILES = ("package.json", "main.cjs", "tray.cjs", "worker.cjs", "preload.cjs", "index.html", "menu.js",
         "menu.css", "pricing.cjs", "sync.cjs", "collector.cjs", "report.cjs", "store.cjs", "fixture.cjs")


def run(*args):
    subprocess.run(args, check=True)


def build(platform):
    if platform == "darwin-arm64":
        run(sys.executable, SOURCE / "build_native.py")
        return
    archive = OUT / (platform + ".zip")
    if not archive.exists():
        url = f"https://github.com/electron/electron/releases/download/v{ELECTRON}/electron-v{ELECTRON}-{platform}.zip"
        run("curl", "--fail", "-L", "--retry", "3", url, "-o", archive)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != HASHES[platform]:
        raise ValueError(f"Unexpected Electron archive: {archive}")
    stage = OUT / ("dist-" + platform)
    if stage.exists():
        shutil.rmtree(stage)
    stage.mkdir(parents=True)
    bundle = stage / "CodexBar Fleet"
    run("ditto", "-x", "-k", archive, bundle)
    resources = bundle / "resources"
    (bundle / "electron.exe").rename(bundle / "CodexBarFleet.exe")
    (resources / "default_app.asar").unlink()
    client = resources / "app"
    client.mkdir()
    for filename in FILES:
        shutil.copyfile(SOURCE / filename, client / filename)
    shutil.copyfile(ROOT / "LICENSE", client / "LICENSE")
    output = OUT / f"CodexBar-Fleet-{VERSION}-{platform}.zip"
    shutil.make_archive(str(output.with_suffix("")), "zip", stage, bundle.name)
    print(output)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True, parents=True)
    for target in sys.argv[1:] or ["darwin-arm64", "win32-x64"]:
        build(target)
