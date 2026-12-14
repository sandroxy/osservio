"""Build the development bridge against the SDK's actual AARs and a caller-supplied Uni SDK."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent
NATIVE = ROOT.parents[1] / "native/android"
MODULES = ("core", "store", "runtime", "ui", "export")


def build(destination, classic_sdk, legacy, variant):
    platform = Path(os.environ["ANDROID_HOME"]) / "platforms/android-36/android.jar"
    modules = ["osservio-" + name for name in MODULES]
    subprocess.run([str(NATIVE / "gradlew"), "--max-workers=3", "-q",
                    *[f":{module}:assemble{variant.capitalize()}" for module in modules]], cwd=NATIVE, check=True)
    artifacts = [NATIVE / name / "build/outputs/aar" / f"{name}-{variant}.aar" for name in modules]
    sources = sorted((ROOT.parents[1] / "bridge/android/src").rglob("*.java"))
    libraries = artifacts.copy()
    if legacy:
        libraries.append(classic_sdk / "SDK/libs/uniapp-v8-release.aar")
        sources.append(ROOT / "legacy/OsservioModule.java")
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        scratch = Path(temp)
        classes = scratch / "classes"
        classes.mkdir()
        jars = [platform]
        for library in libraries:
            output = scratch / (library.stem + ".jar")
            with zipfile.ZipFile(library) as archive:
                output.write_bytes(archive.read("classes.jar"))
            jars.append(output)
        subprocess.run(["javac", "--release", "11", "-encoding", "UTF-8", "-Xlint:all", "-Werror",
                        "-classpath", os.pathsep.join(map(str, jars)), "-d", classes, *sources], check=True)
        with zipfile.ZipFile(scratch / "classes.jar", "w", zipfile.ZIP_DEFLATED) as jar:
            for entry in sorted(classes.rglob("*.class")):
                jar.write(entry, entry.relative_to(classes))
        with zipfile.ZipFile(destination / "osservio-uni.aar", "w", zipfile.ZIP_DEFLATED) as out:
            out.write(scratch / "classes.jar", "classes.jar")
            out.writestr("AndroidManifest.xml", '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.sandrox.osservio.uni"><uses-sdk android:minSdkVersion="23"/></manifest>')
            out.writestr("proguard.txt", "-keep class com.sandrox.osservio.uni.OsservioModule { public *; }\n" if legacy else "")
    for source in artifacts:
        shutil.copyfile(source, destination / (source.stem.removesuffix("-" + variant) + ".aar"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--classic-sdk", type=Path)
    parser.add_argument("--legacy", action="store_true")
    parser.add_argument("--variant", choices=("debug", "release"), default="debug")
    args = parser.parse_args()
    if args.legacy and not args.classic_sdk:
        parser.error("--legacy requires --classic-sdk")
    build(args.output, args.classic_sdk, args.legacy, args.variant)
