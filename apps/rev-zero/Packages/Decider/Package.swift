// swift-tools-version: 6.2
import PackageDescription

// Quick decisions on the device: see docs/decider.md. MLX is Apple's, and the one Swift package this app takes from
// outside (D43). The exact version is pinned, because the weights were checked with it.
let package = Package(
    name: "Decider",
    platforms: [.iOS(.v26), .macOS(.v26)],
    products: [.library(name: "Decider", targets: ["Decider"])],
    dependencies: [
        // Without its default trait, which is for clusters of Macs.
        .package(url: "https://github.com/ml-explore/mlx-swift", exact: "0.33.1", traits: []),
    ],
    targets: [
        .target(
            name: "Decider", dependencies: [.product(name: "MLX", package: "mlx-swift")],
            resources: [.copy("decider.safetensors")]
        ),
        // Answers questions from a file on a Mac, to measure the model with the app's own code.
        .executableTarget(name: "decide", dependencies: ["Decider"]),
    ]
)
