// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "FeedbackSDK",
    platforms: [.iOS(.v15)],
    products: [.library(name: "FeedbackSDK", targets: ["FeedbackSDK"])],
    targets: [
        .target(name: "FeedbackSDK", resources: [.process("Resources")]),
        .testTarget(name: "FeedbackSDKTests", dependencies: ["FeedbackSDK"])
    ]
)
