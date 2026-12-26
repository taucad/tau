// swift-tools-version: 6.2
import PackageDescription

// Language models on the device: see docs/device-models.md. Both packages are Apple's (D60). mlx-swift is pinned to the
// Decider's version, so that the app has one.
let package = Package(
    name: "DeviceModels",
    platforms: [.iOS(.v26), .macOS(.v26)],
    products: [.library(name: "DeviceModels", targets: ["DeviceModels"])],
    dependencies: [
        .package(url: "https://github.com/ml-explore/mlx-swift", exact: "0.33.1", traits: []),
        // By revision, because its grammar target sets an unsafe flag, which SwiftPM refuses in a released version.
        // Without its default trait, which needs iOS 27.
        .package(
            url: "https://github.com/ml-explore/mlx-swift-lm", revision: "e1862000dc1abe22317b907bf56ca84e1d23ee01", traits: []
        ),
    ],
    targets: [
        .target(
            name: "DeviceModels",
            dependencies: [
                .product(name: "MLX", package: "mlx-swift"),
                .product(name: "MLXLLM", package: "mlx-swift-lm"),
                .product(name: "MLXLMCommon", package: "mlx-swift-lm"),
                .product(name: "MLXGuidedGeneration", package: "mlx-swift-lm"),
            ]
        ),
        // Runs a model on a Mac, to check and measure it with the app's own code.
        .executableTarget(name: "tell", dependencies: ["DeviceModels", .product(name: "MLX", package: "mlx-swift")]),
    ]
)
