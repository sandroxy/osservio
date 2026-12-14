// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "OsservioBridge",
    platforms: [.iOS(.v13)],
    products: [.library(name: "OsservioBridge", type: .dynamic, targets: ["OsservioBridge"])],
    dependencies: [.package(name: "Osservio", path: "../..")],
    targets: [
        .target(name: "OsservioBridge", dependencies: [
            .product(name: "OsservioCore", package: "Osservio"),
            .product(name: "OsservioStore", package: "Osservio"),
            .product(name: "OsservioRuntime", package: "Osservio"),
            .product(name: "OsservioUI", package: "Osservio"),
            // DCloud also links ZIPFoundation. Give the exporter's Swift classes distinct runtime names.
            .product(name: "OsservioExport", package: "Osservio",
                     moduleAliases: ["ZIPFoundation": "OsservioBridgeZIPFoundation"]),
            .product(name: "OsservioCrash", package: "Osservio")
        ]),
        .testTarget(name: "OsservioBridgeTests", dependencies: ["OsservioBridge"])
    ]
)
