"""Build separate desktop bundles on a Mac, without touching any user profile."""
from pathlib import Path
import hashlib
import json
import plistlib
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
    "darwin-arm64": "1eab22e1101e3e3ef23e8a6972a9cf8c10c8e3b0d20609256ab6e6d96166db31",
}
FILES = ("package.json", "main.cjs", "worker.cjs", "preload.cjs", "index.html", "menu.js",
         "menu.css", "pricing.cjs", "sync.cjs", "collector.cjs", "report.cjs", "store.cjs", "fixture.cjs")


def run(*args):
    subprocess.run(args, check=True)


def build(platform):
    archive = OUT / (platform + ".zip")
    if not archive.exists():
        url = f"https://github.com/electron/electron/releases/download/v{ELECTRON}/electron-v{ELECTRON}-{platform}.zip"
        run("curl", "--fail", "-L", "--retry", "3", url, "-o", archive)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != HASHES[platform]:
        raise ValueError(f"Unexpected Electron archive: {archive}")
    mac = platform.startswith("darwin")
    stage = OUT / ("dist-" + platform)
    if stage.exists():
        shutil.rmtree(stage)
    stage.mkdir(parents=True)
    bundle = stage / ("CodexBar Fleet.app" if mac else "CodexBar Fleet")
    run("ditto", "-x", "-k", archive, stage if mac else bundle)
    if mac:
        (stage / "Electron.app").rename(bundle)
        resources = bundle / "Contents/Resources"
        info = bundle / "Contents/Info.plist"
        meta = plistlib.loads(info.read_bytes())
        meta.pop("ElectronAsarIntegrity", None)
        meta.update(CFBundleIdentifier="local.codexbar.fleet", CFBundleName="CodexBar Fleet",
                    CFBundleDisplayName="CodexBar Fleet", CFBundleShortVersionString=VERSION,
                    CFBundleVersion=VERSION, LSUIElement=True)
        info.write_bytes(plistlib.dumps(meta))
        shutil.copyfile(ROOT / "Icon.icns", resources / "electron.icns")
        for name in ("LICENSE", "LICENSES.chromium.html"):
            shutil.copyfile(stage / name, resources / name)
    else:
        resources = bundle / "resources"
        (bundle / "electron.exe").rename(bundle / "CodexBarFleet.exe")
    (resources / "default_app.asar").unlink()
    client = resources / "app"
    client.mkdir()
    for filename in FILES:
        shutil.copyfile(SOURCE / filename, client / filename)
    shutil.copyfile(ROOT / "LICENSE", client / "LICENSE")
    if mac:
        run("codesign", "--deep", "--force", "--sign", "-", bundle)
        run("codesign", "--verify", "--deep", "--strict", bundle)
    output = OUT / f"CodexBar-Fleet-{VERSION}-{platform}.zip"
    if mac:
        run("ditto", "-c", "-k", "--keepParent", "--sequesterRsrc", bundle, output)
    else:
        shutil.make_archive(str(output.with_suffix("")), "zip", stage, bundle.name)
    print(output)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True, parents=True)
    for target in sys.argv[1:] or HASHES:
        build(target)
