"""Assemble one local source module. All build inputs live in this repository."""
import argparse
import json
from pathlib import Path
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from android.build import build as android
from bridge.ios.build import build as ios, BUNDLES

ROOT = Path(__file__).resolve().parent
PLUGIN = "Sandrox-Osservio"


def prepare(mode, sdk, classic, output):
    legacy = mode == "legacy"
    if output.name != PLUGIN or output.exists():
        raise ValueError("Select an unused development directory named " + PLUGIN)
    manifest = json.loads((ROOT.parent / "plugin.json").read_text())
    package = {"id": PLUGIN, "name": PLUGIN, "displayName": manifest["displayName"],
               "version": manifest["version"], "description": "Osservio native inspector for Uni apps"}
    if legacy:
        output.mkdir(parents=True)
        android_libs = output / "android"
        frameworks = resources = output / "ios"
        dependencies = json.loads((ROOT / "uts/utssdk/app-android/config.json").read_text())["dependencies"]
        def plugin(name):
            return {"type": "module", "name": PLUGIN, "class": name}
        package.update({"_dp_type": "nativeplugin", "_dp_nativeplugin": {
            "android": {"integrateType": "aar", "minSdkVersion": 23, "dependencies": dependencies,
                        "plugins": [plugin("com.sandrox.osservio.uni.OsservioModule")]},
            "ios": {"integrateType": "framework", "deploymentTarget": "13.0",
                    "frameworks": ["OsservioBridge.framework"], "embedFrameworks": ["OsservioBridge.framework"],
                    "resources": list(BUNDLES), "plugins": [plugin("OsservioModule")]}}})
    else:
        package.update({"dcloudext": {"type": "uts"}, "uni_modules": {"dependencies": []}})
        shutil.copytree(ROOT / "uts/utssdk", output / "utssdk")
        android_libs = output / "utssdk/app-android/libs"
        frameworks = output / "utssdk/app-ios/Frameworks"
        resources = output / "utssdk/app-ios/Resources"
    shutil.copytree(ROOT.parent / "bridge/js", output / "js_sdk")
    shutil.copytree(ROOT / "js", output / "js_sdk", dirs_exist_ok=True)
    if not legacy:
        shutil.copyfile(ROOT / "uts/client.uts", output / "js_sdk/client.uts")
    android(android_libs, classic / "android", legacy, "debug")
    arch = "arm64" if mode == "x" or sdk == "iphoneos" else "x86_64"
    ios(frameworks, resources, sdk, arch, legacy, classic / "ios")
    for name in ("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"):
        shutil.copyfile(ROOT.parent / name, output / name)
    shutil.copytree(ROOT.parent / "licenses", output / "licenses")
    (output / "package.json").write_text(json.dumps(package, indent=2) + "\n")
    (output / "development.json").write_text(json.dumps({
        "kind": "plugin-source-development", "acceptanceEligible": False, "mode": mode,
        "iosSDK": sdk, "iosArchitecture": arch}) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("legacy", "uts", "x"), required=True)
    parser.add_argument("--ios-sdk", choices=("iphoneos", "iphonesimulator"), required=True)
    parser.add_argument("--classic", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    prepare(args.mode, args.ios_sdk, args.classic, args.output)
