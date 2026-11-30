// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "RelaySDK",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "RelaySDK", targets: ["RelaySDK"]),
        .library(name: "RelayReplay", targets: ["RelayReplay"])
    ],
    targets: [
        .target(name: "RelaySDK", path: "sdk/ios/Sources/RelaySDK", resources: [.process("Resources")]),
        .target(name: "RelayReplay", dependencies: ["RelaySDK"], path: "sdk/ios/Sources/RelayReplay", resources: [.process("Resources")]),
        .testTarget(name: "RelaySDKTests", dependencies: ["RelaySDK", "RelayReplay"], path: "sdk/ios/Tests/RelaySDKTests")
    ]
)
