import Foundation

/// A finished model that comes with the app, in `content/examples`.
nonisolated struct Example: Identifiable, Sendable {
    /// The name of its folder.
    let id: String
    let name: String
    let symbol: String
    let entry: String

    var folder: URL? { Bundle.main.url(forResource: id, withExtension: nil, subdirectory: "examples") }

    static let all = [
        Example(id: "heat-exchanger", name: "Heat exchanger", symbol: "thermometer.variable", entry: "heat-exchanger.usda"),
        Example(id: "robot-arm", name: "Robot arm", symbol: "gearshape.2", entry: "robot-arm.usda"),
        Example(id: "keepsake-box", name: "Keepsake box", symbol: "shippingbox", entry: "keepsake-box.usda"),
    ]
}
