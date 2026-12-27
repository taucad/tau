import Foundation
import RevZeroCore

/// Plain words for what the model's text calls things. Nobody should have to read OpenSCAD.
nonisolated enum Naming {
    /// `hole_diameter` and `holeDiameter` both read "Hole diameter".
    static func words(_ identifier: String) -> String {
        // A name with a space was written for people.
        if identifier.contains(" ") { return identifier.prefix(1).uppercased() + identifier.dropFirst() }
        var words = ""
        for character in identifier.drop(while: { $0 == "$" || $0 == "_" }) {
            if character == "_" {
                words.append(" ")
            } else {
                if character.isUppercase, words.last?.isLowercase == true { words.append(" ") }
                words.append(contentsOf: character.lowercased())
            }
        }
        return words.prefix(1).uppercased() + words.dropFirst()
    }

    /// In an assembly a value is named after its part, as in `Core.cell`. The group already says which part.
    static func parameter(_ name: String) -> String {
        words(name.split(separator: ".").last.map(String.init) ?? name)
    }

    /// An assembly's part and where it sits, from a name such as `Arm/Wrist/Grip`. The first name is the whole assembly,
    /// which the title of the screen already says.
    static func part(_ name: String) -> (title: String?, place: String) {
        let names = name.split(separator: "/").dropFirst().map { words(String($0)) }
        return (names.last, names.dropLast().joined(separator: ", "))
    }

    /// Where the copies of a part sit. Many places are only counted.
    static func places(_ names: [String]) -> String {
        var seen: Set<String> = []
        let places = names.map { part($0).place }.filter { seen.insert($0).inserted && !$0.isEmpty }
        return places.count > 2 ? "\(places.count) places" : places.joined(separator: " · ")
    }

    static func operation(_ node: OutlineNode) -> (title: String, symbol: String) {
        switch node.name {
        case "cube": ("Box", "cube")
        case "sphere": ("Ball", "circle.fill")
        case "cylinder": ("Cylinder", "cylinder")
        case "polyhedron": ("Solid", "diamond")
        case "square": ("Rectangle", "rectangle")
        case "circle": ("Circle", "circle")
        case "polygon": ("Outline", "pentagon")
        case "text": ("Text", "textformat")
        case "union": ("Join", "square.on.square")
        case "difference": ("Cut", "square.on.square.dashed")
        case "intersection": ("Overlap", "square.on.square.intersection.dashed")
        case "translate": ("Move", "arrow.up.and.down.and.arrow.left.and.right")
        case "rotate": ("Turn", "rotate.3d")
        case "scale", "resize": ("Resize", "arrow.up.left.and.arrow.down.right")
        case "mirror": ("Mirror", "arrow.left.and.right.righttriangle.left.righttriangle.right")
        case "color": ("Colour", "paintpalette")
        case "linear_extrude": ("Extrude", "square.stack.3d.up")
        case "rotate_extrude": ("Revolve", "arrow.triangle.2.circlepath")
        case "hull": ("Wrap", "seal")
        case "minkowski", "offset": ("Round over", "app")
        case "for", "intersection_for": ("Repeat", "repeat")
        case "if", "else": ("Only when", "arrow.triangle.branch")
        default: (words(node.name), node.kind == .definition ? "puzzlepiece" : "shippingbox")
        }
    }

    static func argument(_ name: String) -> String {
        switch name {
        case "": "When"
        case "h", "height": "Height"
        case "r": "Radius"
        case "r1": "Bottom radius"
        case "r2": "Top radius"
        case "d": "Diameter"
        case "d1": "Bottom diameter"
        case "d2": "Top diameter"
        case "v": "By"
        case "a": "Angle"
        case "c": "Colour"
        case "center": "Centred"
        case "$fn": "Smoothness"
        case "$fa": "Smoothest angle"
        case "$fs": "Smallest detail"
        default: words(name)
        }
    }
}

/// Reading and writing the few literals a control can change.
nonisolated enum Literal {
    static func number(_ literal: String) -> Double? { Double(literal.trimmingCharacters(in: .whitespaces)) }

    static func vector(_ literal: String) -> [Double]? {
        let text = literal.trimmingCharacters(in: .whitespaces)
        guard text.hasPrefix("["), text.hasSuffix("]") else { return nil }
        let items = text.dropFirst().dropLast().split(separator: ",")
        let numbers = items.compactMap { number(String($0)) }
        return numbers.count == items.count && !numbers.isEmpty ? numbers : nil
    }

    static func text(_ literal: String) -> String? {
        guard literal.count >= 2, literal.hasPrefix("\""), literal.hasSuffix("\"") else { return nil }
        return String(literal.dropFirst().dropLast())
            .replacing("\\\"", with: "\"").replacing("\\\\", with: "\\")
    }

    static func quoted(_ text: String) -> String {
        "\"" + text.replacing("\\", with: "\\\\").replacing("\"", with: "\\\"").replacing("\n", with: " ") + "\""
    }

    /// At most four decimals and never an exponent, which OpenSCAD accepts but people do not expect.
    static func format(_ value: Double) -> String {
        let rounded = (value * 10_000).rounded() / 10_000
        return rounded.formatted(.number.precision(.fractionLength(0...4)).grouping(.never).locale(Locale(identifier: "en_US_POSIX")))
    }

    static func format(_ values: [Double]) -> String { "[" + values.map(format).joined(separator: ", ") + "]" }
}
