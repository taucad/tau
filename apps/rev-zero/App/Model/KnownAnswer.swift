import Foundation

/// A kind of analysis, and how near it comes to an answer that is known. `core/examples/analyses` measures every one and
/// writes the list, `content/analyses.json`.
nonisolated struct KnownAnswer: Identifiable, Hashable, Codable, Sendable {
    let id: String
    let group: String
    let name: String
    /// The model that shows it.
    let example: String?
    /// Where the known answer is from.
    let source: String
    /// How far off it may be, as a share.
    let band: Double
    /// None of the three while Rev0 cannot do it yet.
    let measured: Double?
    let known: Double?
    let unit: String?

    private struct List: Codable { let analyses: [KnownAnswer] }

    struct Group: Identifiable, Sendable {
        let name: String
        let answers: [KnownAnswer]
        var id: String { name }
    }

    static let all: [KnownAnswer] = {
        guard let list = Bundle.main.url(forResource: "analyses", withExtension: "json"), let data = try? Data(contentsOf: list) else { return [] }
        return (try? JSONDecoder().decode(List.self, from: data))?.analyses ?? []
    }()
    static let ready = all.filter { $0.measured != nil }
    static let waiting = all.filter { $0.measured == nil }
    /// In the order of the list, each group once.
    static let groups: [Group] = ready.reduce(into: [String]()) { if !$0.contains($1.group) { $0.append($1.group) } }
        .map { name in Group(name: name, answers: ready.filter { $0.group == name }) }

    /// “Worked out 8.937 W, known 8.939 W”.
    var comparison: String? {
        guard let measured, let known, let unit else { return nil }
        let digits = FloatingPointFormatStyle<Double>.number.precision(.significantDigits(1...4))
        return "Worked out \(measured.formatted(digits)) \(unit), known \(known.formatted(digits)) \(unit)"
    }
}
