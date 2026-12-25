import Foundation

/// A finished model that comes with the app, in `content/examples`.
nonisolated struct Example: Identifiable, Sendable {
    /// The name of its folder.
    let id: String
    let name: String
    let symbol: String
    /// What it shows, in a few words.
    let detail: String
    let entry: String

    init(_ id: String, _ name: String, _ symbol: String, _ detail: String, entry: String) {
        self.id = id
        self.name = name
        self.symbol = symbol
        self.detail = detail
        self.entry = entry
    }

    var folder: URL? { Bundle.main.url(forResource: id, withExtension: nil, subdirectory: "examples") }

    struct Group: Identifiable, Sendable {
        let name: String
        let detail: String
        let examples: [Example]
        var id: String { name }
    }

    static let all = groups.flatMap(\.examples)
    static func with(id: String) -> Example? { all.first { $0.id == id } }

    /// First those that mix ways of modelling, then each way on its own.
    static let groups = [
        Group(name: "Everything together", detail: "Each puts parts from different kinds of model into one object.", examples: [
            Example("lantern", "Lantern", "lightbulb", "All four kinds in one, with a sleeve that slides", entry: "lantern.usda"),
            Example("sensor-case", "Sensor in a case", "sensor", "A circuit board in an exact case, under a lid", entry: "sensor-case.usda"),
            Example("gearbox", "Gearbox", "gearshape.2", "An exact housing around two gears that turn", entry: "gearbox.usda"),
            Example("heat-exchanger", "Heat exchanger", "thermometer.variable", "An exact housing around a folded core", entry: "heat-exchanger.usda"),
            Example("light-bracket", "Light bracket", "books.vertical", "An exact frame filled with a lattice", entry: "light-bracket.usda"),
            Example("desk-lamp", "Desk lamp", "lamp.desk", "A turned stand and a shade that tilts", entry: "desk-lamp.usda"),
        ]),
        Group(name: "Exact shapes", detail: "True curves, fillets and bevels. They can be shared as STEP.", examples: [
            Example("bearing-block", "Bearing block", "circle.circle", "Fillets, bevels and sunk holes", entry: "main.ts"),
            Example("duct", "Duct", "wind", "A loft from a rectangle to a circle, with an even wall", entry: "main.ts"),
            Example("grab-handle", "Grab handle", "hand.raised", "A bar swept along a bent path", entry: "main.ts"),
            Example("bottle", "Bottle", "waterbottle", "A hollow body with a threaded neck", entry: "main.ts"),
            Example("twisted-vase", "Twisted vase", "camera.macro", "Twist and an S-shaped profile", entry: "main.ts"),
            Example("storage-box", "Storage box", "tray", "Stacks on a standard grid", entry: "main.ts"),
            Example("helical-gear", "Helical gear", "gearshape", "Curved teeth with bevelled ends", entry: "main.ts"),
            Example("copper-lamp", "Copper lamp", "light.recessed", "Eight thin turned parts", entry: "main.ts"),
            Example("bench-vise", "Bench vise", "wrench.and.screwdriver", "Many parts and a real thread", entry: "main.ts"),
            Example("v8-engine", "V8 engine", "engine.combustion", "The heaviest one. Give it a while", entry: "main.ts"),
        ]),
        Group(name: "Plain solids", detail: "Built from simple shapes, joined and cut.", examples: [
            Example("gears-and-screws", "Gears and screws", "gearshape.2", "Made with a library of standard parts", entry: "main.scad"),
            Example("fluted-vase", "Fluted vase", "camera.macro", "One seamless surface", entry: "main.scad"),
            Example("dollhouse", "Dollhouse", "house", "Many small parts from several files", entry: "main.scad"),
            Example("quadcopter", "Quadcopter", "airplane", "More than thirty kinds of part", entry: "main.scad"),
            Example("chess-set", "Chess set", "crown", "Thirty-two pieces and a board", entry: "main.scad"),
        ]),
        Group(name: "Lattices", detail: "Grown from a formula, one small cell at a time.", examples: [
            Example("gyroid-ball", "Gyroid ball", "circle.grid.cross", "One folded wall, cut to a ball", entry: "main.field"),
            Example("lattice-tube", "Lattice tube", "cylinder", "A net of struts between two rims", entry: "main.field"),
            Example("wave-shade", "Wave shade", "lamp.ceiling", "A waving wall with openings", entry: "main.field"),
        ]),
        Group(name: "Circuit boards", detail: "Finished boards, as their own editor saved them.", examples: [
            Example("led-board", "LED board", "cpu", "Parts on one side", entry: "main.circuit.json"),
            Example("two-sided-board", "Two-sided board", "memorychip", "Parts on both sides", entry: "main.circuit.json"),
        ]),
        Group(name: "Moving parts", detail: "Take hold of a part and move it.", examples: [
            Example("robot-arm", "Robot arm", "gearshape.arrow.triangle.2.circlepath", "Four joints and a gripper", entry: "robot-arm.usda"),
            Example("keepsake-box", "Keepsake box", "shippingbox", "Wood, stone and brass, with a hinged lid", entry: "keepsake-box.usda"),
        ]),
    ]
}
