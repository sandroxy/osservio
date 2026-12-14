"""Assemble the private, autolinkable React Native development module."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT))
from bridge.ios.build import build as swift_bridge

ANDROID = ("core", "store", "ui", "runtime", "export")


def apple(output, architectures):
    resources = output / "Resources"
    # SwiftPM may preserve read-only privacy manifests. Compare each slice
    # before installing a single copy of the architecture-independent bundles.
    def contents(root):
        return {file.relative_to(root): file.read_bytes() for file in root.rglob("*") if file.is_file()}
    with tempfile.TemporaryDirectory(dir=output) as work:
        args = ["xcodebuild", "-create-xcframework"]
        for sdk, archs in [("iphoneos", ["arm64"]), ("iphonesimulator", architectures)]:
            frameworks = []
            for arch in archs:
                target = Path(work, sdk, arch)
                inputs = target / "Resources"
                swift_bridge(target, inputs, sdk, arch, False, None)
                if not resources.exists():
                    inputs.rename(resources)
                elif contents(inputs) != contents(resources):
                    raise ValueError("Osservio resource bundles differ across iOS slices")
                frameworks.append(target / "OsservioBridge.framework")
            if len(frameworks) > 1:
                merged = Path(work, sdk, "OsservioBridge")
                subprocess.run(["xcrun", "lipo", "-create", *[p / "OsservioBridge" for p in frameworks],
                                "-output", merged], check=True)
                merged.replace(frameworks[0] / "OsservioBridge")
            args.extend(["-framework", frameworks[0]])
        subprocess.run([*args, "-output", output / "Frameworks/OsservioBridge.xcframework"], check=True)


def android(output):
    native = ROOT / "native/android"
    names = ["osservio-" + name for name in ANDROID]
    subprocess.run([native / "gradlew", "--max-workers=3", "-q", *[f":{name}:assembleDebug" for name in names]],
                   cwd=native, check=True)
    libs = output / "libs"
    libs.mkdir()
    for name in names:
        shutil.copy2(native / name / "build/outputs/aar" / f"{name}-debug.aar", libs / f"{name}.aar")


def prepare(output, platform, simulator_arch):
    version = json.loads((ROOT / "plugin.json").read_text())["version"]
    package = json.loads((HERE / "package.json").read_text())
    if version != package["version"] or not package["private"]:
        raise ValueError("Expected a private development module at the SDK version")
    output.mkdir(parents=True, exist_ok=False)
    for file in ("package.json", "index.js", "network.js", "index.d.ts", "app.plugin.js", "OsservioReactNative.podspec"):
        shutil.copy2(HERE / file, output / file)
    for file in ("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"):
        shutil.copy2(ROOT / file, output / file)
    for folder in ("src", "ios", "android"):
        shutil.copytree(HERE / folder, output / folder, ignore=shutil.ignore_patterns("build", ".gradle", ".cxx", ".DS_Store"))
    shutil.copytree(ROOT / "licenses", output / "licenses")
    shutil.copytree(ROOT / "bridge/js", output / "shared")
    shutil.copytree(ROOT / "bridge/android/src", output / "android/src/main/java", dirs_exist_ok=True)
    if platform in ("android", "both"):
        android(output / "android")
    if platform in ("ios", "both"):
        apple(output / "ios", simulator_arch.split())


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--platform", choices=("android", "ios", "both"), default="both")
    parser.add_argument("--simulator-arch", choices=("arm64", "x86_64", "arm64 x86_64"), default="arm64")
    options = parser.parse_args()
    prepare(options.output.resolve(), options.platform, options.simulator_arch)
