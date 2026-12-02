// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "feedbackrelay_replay",
    platforms: [.iOS(.v15)],
    products: [.library(name: "feedbackrelay-replay", targets: ["feedbackrelay_replay"])],
    dependencies: [.package(name: "FlutterFramework", path: "../FlutterFramework")],
    targets: [.target(
        name: "feedbackrelay_replay",
        dependencies: [.product(name: "FlutterFramework", package: "FlutterFramework")],
        resources: [.process("Native/Resources")]
    )]
)
