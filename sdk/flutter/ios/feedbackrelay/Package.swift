// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "feedbackrelay",
    platforms: [.iOS(.v15)],
    products: [.library(name: "feedbackrelay", targets: ["feedbackrelay"])],
    dependencies: [.package(name: "FlutterFramework", path: "../FlutterFramework")],
    targets: [.target(
        name: "feedbackrelay",
        dependencies: [.product(name: "FlutterFramework", package: "FlutterFramework")],
        resources: [.process("Native/Resources")]
    )]
)
