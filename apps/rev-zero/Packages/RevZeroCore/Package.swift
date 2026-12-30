// swift-tools-version: 6.2
import PackageDescription

// Both the XCFramework and the Swift file under Sources are written by
// `scripts/build-core.sh` from the Rust crate in `core/`; neither is committed.
let package = Package(
    name: "RevZeroCore",
    platforms: [.iOS(.v26), .macOS(.v26)],
    products: [.library(name: "RevZeroCore", targets: ["RevZeroCore"])],
    targets: [
        .binaryTarget(name: "RevZeroCoreFFI", path: "RevZeroCoreFFI.xcframework"),
        .target(
            name: "RevZeroCore", dependencies: ["RevZeroCoreFFI"],
            // OpenCascade is C++, and Replicad's scripts run in the system's own JavaScript engine.
            linkerSettings: [.linkedLibrary("c++"), .linkedFramework("JavaScriptCore")]
        ),
    ]
)
