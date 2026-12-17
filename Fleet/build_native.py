"""Build the upstream macOS app with a Fleet helper. Never modify dependency checkouts."""
from pathlib import Path
import hashlib
import plistlib
import tarfile
import re
import shutil
import subprocess
import sys

SOURCE = Path(__file__).resolve().parent
ROOT = SOURCE.parent
OUT = ROOT / ".build/fleet"
WORK = OUT / "native"
CLT = Path("/Library/Developer/CommandLineTools")
SDK = CLT / "SDKs/MacOSX26.5.sdk"
CONFIG = "debug" if "--debug" in sys.argv else "release"


def write_changed(file, text):
    if not file.exists() or file.read_text() != text:
        if file.exists():
            file.chmod(0o644)
        file.write_text(text)


def expand_entry(match):
    name, kind, value = match.groups()
    kind = kind or value.removesuffix("()").removesuffix(".default")
    key = name[0].upper() + name[1:] + "Key"
    return f"""private struct {key}: EnvironmentKey {{
        static let defaultValue: {kind} = {value or "nil"}
    }}
    var {name}: {kind} {{
        get {{ self[{key}.self] }}
        set {{ self[{key}.self] = newValue }}
    }}"""


def prepare_clt():
    # CLT omits SwiftUIMacros, PreviewsMacros and actool. Use the last SDK with
    # property-wrapper State and expand EnvironmentValues.Entry in a staged copy.
    WORK.mkdir(parents=True, exist_ok=True)
    shortcuts = ROOT / ".build/checkouts/KeyboardShortcuts"
    if not shortcuts.exists():
        subprocess.run(["swift", "package", "resolve"], cwd=ROOT, check=True)
    for name in ("Tests", "TestsLinux", "TestsPlugin"):
        if not (WORK / name).exists():
            (WORK / name).symlink_to(ROOT / name, target_is_directory=True)
    for folder, dest in [(ROOT / "Sources", "Sources"), (shortcuts, "KeyboardShortcuts")]:
        subprocess.run(["rsync", "-a", "--delete", "--exclude=.git", "--chmod=u+w",
                        str(folder) + "/", str(WORK / dest) + "/"], check=True)
    for folder in [WORK / "KeyboardShortcuts/Sources", WORK / "Sources/CodexBar/Menu"]:
        for file in folder.rglob("*.swift"):
            text = file.read_text()
            if file.name == "Utilities.swift" and "KeyboardShortcuts" in file.parts:
                text = text.replace("bundle: .module,", 'bundle: Bundle.main.url(forResource: "KeyboardShortcuts_KeyboardShortcuts", withExtension: "bundle").flatMap(Bundle.init(url:)) ?? .main,')
            if file.name == "Recorder.swift" and "#Preview {" in text:
                text = text.split("#Preview {")[0] + "#endif\n"
            text = re.sub(r"@Entry\s+var (\w+)(?:: ([^\n =]+))?(?: = ([^\n]+))?", expand_entry, text)
            write_changed(file, text)
    package = (ROOT / "Package.swift").read_text()
    package = re.sub(r'\.package\(url: "[^"]+/KeyboardShortcuts",[^\n]+\),',
                     '.package(path: "KeyboardShortcuts"),', package)
    write_changed(WORK / "Package.swift", package)
    if not (WORK / "Package.resolved").exists():
        shutil.copy(ROOT / "Package.resolved", WORK)


def build():
    clt = Path(subprocess.check_output(["xcode-select", "-p"], text=True).strip()) == CLT
    args = ["swift", "build", "--product", "CodexBar", "-c", CONFIG, "-j", "6"]
    if clt:
        prepare_clt()
        args += ["--build-system", "native", "--sdk", str(SDK)]
    cwd = WORK if clt else ROOT
    subprocess.run(args, cwd=cwd, check=True)
    return Path(subprocess.check_output(args + ["--show-bin-path"], cwd=cwd, text=True).strip())


def node_runtime():
    runtime = OUT / "node"
    checksum = "8294b7aa9b03997481c06babf1e8b270c859358f27da57a11509afe537ac381d"
    archive = OUT / "node.tar.gz"
    if not archive.exists():
        subprocess.run(["curl", "-fsSL", "--retry", "3", "-o", archive,
                        "https://nodejs.org/dist/v24.19.0/node-v24.19.0-darwin-arm64.tar.gz"], check=True)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != checksum:
        raise ValueError("Unexpected Node.js archive")
    with tarfile.open(archive) as contents:
        for filename, target in [("bin/node", runtime), ("LICENSE", OUT / "Node-LICENSE")]:
            target.write_bytes(contents.extractfile("node-v24.19.0-darwin-arm64/" + filename).read())
    runtime.chmod(0o755)
    return runtime


def package(products):
    bundle = OUT / "mac-native" / "CodexBar Fleet.app"
    if bundle.exists():
        shutil.rmtree(bundle)
    contents = bundle / "Contents"
    resources = contents / "Resources"
    for name in ["MacOS", "Frameworks", "Helpers", "Resources/Fleet"]:
        (contents / name).mkdir(parents=True)
    executable = contents / "MacOS/CodexBarFleet"
    shutil.copy2(products / "CodexBar", executable)
    shutil.copytree(products / "Sparkle.framework", contents / "Frameworks/Sparkle.framework", symlinks=True)
    subprocess.run(["install_name_tool", "-add_rpath", "@executable_path/../Frameworks", executable], check=True)
    if CONFIG == "release":
        subprocess.run(["strip", "-S", executable], check=True)
    for item in products.glob("*.bundle"):
        if "Tests" not in item.name:
            shutil.copytree(item, resources / item.name, symlinks=True)
    shutil.copytree(ROOT / "Sources/CodexBar/Resources", resources, dirs_exist_ok=True)
    shutil.copy2(ROOT / "Icon.icns", resources)
    shutil.copy2(ROOT / "LICENSE", resources)
    shutil.copy2(node_runtime(), contents / "Helpers/FleetNode")
    shutil.copy2(OUT / "Node-LICENSE", resources)
    for name in ("native", "worker", "collector", "report", "store", "sync", "pricing"):
        shutil.copy2(SOURCE / (name + ".cjs"), resources / "Fleet")
    info = dict(CFBundleIdentifier="local.codexbar.fleet", CFBundleName="CodexBar Fleet",
                CFBundleExecutable="CodexBarFleet", CFBundlePackageType="APPL", LSUIElement=True,
                CFBundleIconFile="Icon", CFBundleShortVersionString="0.2.0", CFBundleVersion="2",
                LSMinimumSystemVersion="14.0", CFBundleDevelopmentRegion="en",
                NSHumanReadableCopyright="Based on CodexBar © Peter Steinberger. MIT License.")
    (contents / "Info.plist").write_bytes(plistlib.dumps(info))
    subprocess.run(["codesign", "--force", "--deep", "--sign", "-", bundle], check=True)
    subprocess.run(["codesign", "--verify", "--strict", "--deep", bundle], check=True)
    if CONFIG == "release":
        output = OUT / "CodexBar-Fleet-0.2.0-darwin-arm64.zip"
        subprocess.run(["ditto", "-c", "-k", "--keepParent", bundle, output], check=True)
    return bundle


if __name__ == "__main__":
    print(package(build()))
