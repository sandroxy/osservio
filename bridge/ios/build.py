"""Materialize one iOS platform/architecture for local framework development."""
import argparse
import json
from pathlib import Path
import plistlib
import shutil
import subprocess

ROOT = Path(__file__).resolve().parent
NAME = "OsservioBridge"
BUNDLES = ("Osservio_OsservioUI.bundle", "Osservio_OsservioRuntime.bundle",
           "Osservio_OsservioCrashSupport.bundle", "Osservio_OsservioCrashBackend.bundle",
           "ZIPFoundation_ZIPFoundation.bundle")


def build(frameworks, resources, sdk, arch, legacy, classic_sdk, variant="debug"):
    scratch = ROOT.parents[1] / ".work/uni/ios-build"
    target = arch + "-apple-ios13.0" + ("-simulator" if sdk == "iphonesimulator" else "")
    sdkroot = subprocess.check_output(["xcrun", "--sdk", sdk, "--show-sdk-path"], text=True).strip()
    command = ["swift", "build", "--package-path", ROOT, "--scratch-path", scratch, "--disable-automatic-resolution",
               "-j", "4", "-c", variant, "--triple", target, "--sdk", sdkroot]
    subprocess.run([*command, "--target", NAME], check=True)
    product = Path(subprocess.check_output([*command, "--show-bin-path"], text=True).strip())
    plan = json.loads((product / "description.json").read_text())
    inputs = plan["writeCommands"][str(product / (NAME + ".product/Objects.LinkFileList"))]["inputs"]
    objects = [Path(item["name"]) for item in inputs if item["kind"] == "file"]
    if not objects or not all(obj.suffix == ".o" and product in obj.parents and obj.is_file() for obj in objects):
        raise ValueError("Unexpected SwiftPM object graph")
    modules = {obj.parent.name for obj in objects}
    if "OsservioBridgeZIPFoundation.build" not in modules or "ZIPFoundation.build" in modules:
        raise ValueError("The bridge exporter must use an isolated ZIPFoundation module")
    bundle = frameworks / (NAME + ".framework")
    (bundle / "Headers").mkdir(parents=True, exist_ok=True)
    (bundle / "Modules").mkdir(exist_ok=True)
    shutil.copyfile(ROOT / (NAME + ".h"), bundle / "Headers" / (NAME + ".h"))
    (bundle / "Modules/module.modulemap").write_text('framework module OsservioBridge { umbrella header "OsservioBridge.h" export * }\n')
    flags = ["-target", target, "-isysroot", sdkroot]
    link = ["xcrun", "--sdk", sdk, "swiftc", "-sdk", sdkroot, "-target", target, "-emit-library",
            "-module-name", NAME, "-lsqlite3", "-lz", "-lc++", "-Xlinker", "-install_name",
            "-Xlinker", "@rpath/OsservioBridge.framework/OsservioBridge", "-o", bundle / NAME]
    if legacy:
        headers = classic_sdk / "SDK/inc"
        libs = classic_sdk / "SDK/Libs"
        includes = ["-I" + str(d) for d in [headers, *sorted(headers.iterdir())] if d.is_dir()]
        module = product / "OsservioModule.o"
        subprocess.run(["xcrun", "--sdk", sdk, "clang", *flags, *includes, "-fobjc-arc", "-F", frameworks,
                        "-c", ROOT.parents[1] / "uni/ios/legacy/OsservioModule.m", "-o", module], check=True)
        link.extend([module, "-F", libs, "-framework", "DCUniBase"])
    subprocess.run([*link, *objects], check=True)
    manifest = json.loads((ROOT.parents[1] / "plugin.json").read_text())
    (bundle / "Info.plist").write_bytes(plistlib.dumps(dict(
        CFBundleExecutable=NAME, CFBundleName=NAME, CFBundleIdentifier="io.github.sandroxy.osservio.bridge",
        CFBundleInfoDictionaryVersion="6.0", CFBundlePackageType="FMWK", CFBundleVersion="1",
        CFBundleShortVersionString=manifest["version"], MinimumOSVersion="13.0",
        CFBundleSupportedPlatforms=["iPhoneSimulator" if sdk == "iphonesimulator" else "iPhoneOS"])))
    # Keep the manifests of the linked crash support targets with the binaries.
    for name in BUNDLES:
        if name != "Osservio_OsservioUI.bundle":
            with (product / name / "PrivacyInfo.xcprivacy").open("rb") as manifest_file:
                plistlib.load(manifest_file)
        shutil.copytree(product / name, resources / name, dirs_exist_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--sdk", choices=("iphoneos", "iphonesimulator"), required=True)
    parser.add_argument("--arch", choices=("arm64", "x86_64"), required=True)
    parser.add_argument("--legacy", action="store_true")
    parser.add_argument("--classic-sdk", type=Path)
    args = parser.parse_args()
    if args.legacy and not args.classic_sdk:
        parser.error("--legacy requires --classic-sdk")
    build(args.output, args.output, args.sdk, args.arch, args.legacy, args.classic_sdk)
