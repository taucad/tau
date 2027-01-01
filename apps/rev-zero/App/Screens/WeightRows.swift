import RevZeroCore
import SwiftUI

/// What the whole model weighs, above its parts. It says what is left out and what was only assumed.
struct WeightRow: View {
    let document: ModelDocument

    var body: some View {
        // The row is there before its value, so that the list does not jump when it comes.
        HStack(spacing: Theme.gap) {
            VStack(alignment: .leading, spacing: 1) {
                Text(document.items.count > 1 ? "Weight of “\(document.about.name)”" : "Weight").styled(.name)
                if let detail = document.weighing?.reservation { Text(detail).styled(.detail) }
            }
            Spacer(minLength: 0)
            if let weighing = document.weighing { Text(weighing.words).styled(.count) }
        }
        .frame(minHeight: Theme.target)
        .listRowBackground(Color.clear)
        // Alone at the top of the list its upper line would stand right under that of the bar.
        .listRowSeparator(document.items.count > 1 ? .automatic : .hidden, edges: .top)
        .accessibilityElement(children: .combine)
    }
}

extension View {
    /// Weighs the model while its parts are in sight, and again after every change.
    func weighs(_ document: ModelDocument) -> some View { modifier(Weighs(document: document)) }
}

private struct Weighs: ViewModifier {
    @Environment(AppModel.self) private var app
    let document: ModelDocument

    /// What a weight depends on.
    private struct Asked: Equatable {
        let scene: UUID?
        let ways: Ways
    }

    func body(content: Content) -> some View {
        let ways = app.ways(in: document.about)
        content.task(id: Asked(scene: document.scene?.id, ways: ways)) { await document.weigh(for: ways) }
    }
}

nonisolated enum Weight {
    static func words(_ micrograms: UInt64) -> String {
        switch weightShown(micrograms: micrograms) {
        case .trace: "under \(number(0.1)) g"
        case .tenthsOfGram(let count): "\(number(Double(count) / 10)) g"
        case .grams(let count): "\(number(Double(count))) g"
        case .hundredthsOfKilogram(let count): "\(number(Double(count) / 100)) kg"
        }
    }

    /// `nil` when nothing is known.
    static func words(_ sum: WeightSum) -> String? {
        switch weightClaim(sum: sum) {
        case .exact: words(sum.micrograms)
        case .assumed: "about \(words(sum.micrograms))"
        case .atLeast: weightShown(micrograms: sum.micrograms) == .trace ? nil : "at least \(words(sum.micrograms))"
        case .nothing: nil
        }
    }

    static func number(_ value: Double) -> String { value.formatted(.number.precision(.fractionLength(0...2))) }
}

nonisolated extension WeighedPart {
    /// Whether its author said what it weighs.
    var isGiven: Bool { if case .given = weight { true } else { false } }

    /// What it is made of, and whether that is only what is usual: "PLA, assumed". How it is made comes after, where that is
    /// not how the project is designed: "Mild steel, sheet metal".
    var said: String? {
        let words = [material.map { isGuessed ? "\($0), assumed" : $0 }, isOwnWay ? way?.inWords : nil].compactMap(\.self)
        return words.isEmpty ? nil : words.joined(separator: ", ")
    }
}

nonisolated extension Weighing {
    var words: String { Weight.words(whole).map { $0.prefix(1).uppercased() + $0.dropFirst() } ?? "Not known" }

    /// What a person has to know beside the number. `nil` when it is all there is to say.
    var reservation: String? {
        var said: [String] = []
        if whole.unknown > 0 {
            let isMaterial = parts.allSatisfy { $0.gap == nil || $0.gap == .noMaterial }
            if whole.unknown == parts.count {
                said.append(isMaterial ? "Nothing says what it is made of." : "It cannot be worked out for this shape.")
            } else {
                let why = isMaterial ? "nothing says what \(whole.unknown == 1 ? "it is" : "they are") made of" : "not everything about them is known"
                said.append("\(count(whole.unknown)) not counted, because \(why).")
            }
        }
        let printed = parts.count { $0.isPrinted }
        if printed > 0 {
            let (filling, some) = (usualFilling(), printed == parts.count ? "Printed" : printed == 1 ? "One part is printed" : "\(printed) parts are printed")
            said.append("\(some) with walls of \(Weight.number(Double(filling.walls) / 1000)) mm and \(filling.infill)% inside.")
        }
        // Of a print the filling is assumed too, and that has been said.
        let guessed = parts.count { $0.isGuessed }
        if guessed > 0 {
            let whose = guessed == parts.count ? "The material" : "The material of \(guessed == 1 ? "one part" : "\(guessed) parts")"
            said.append("\(whose) is assumed.")
        }
        if taken.micrograms > whole.micrograms, let words = Weight.words(taken) { said.append("Making it takes \(words) of material.") }
        return said.isEmpty ? nil : said.joined(separator: " ")
    }

    var named: [String: WeighedPart] {
        parts.reduce(into: [:]) { named, part in for piece in part.pieces { named[piece] = part } }
    }

    private func count(_ parts: UInt32) -> String { parts == 1 ? "One part is" : "\(parts) parts are" }

    /// The line under the name of a part, or of all its copies: "Steel, 8.1 g each".
    /// `named` has the parts by name, for a caller with many lines.
    func line(of names: [String], in named: [String: WeighedPart]) -> String? {
        // A mass that is given for several pieces is theirs together, so it is told once, and only where all of them are.
        let asked = Set(names)
        var told: Set<String> = []
        let found = names.compactMap { named[$0] }.filter { part in
            guard part.pieces.count > 1 else { return true }
            return part.pieces.allSatisfy(asked.contains) && told.insert(part.name ?? "").inserted
        }
        guard let first = found.first else { return nil }
        let material = found.allSatisfy { $0.said == first.said } ? first.said : nil
        let sum = weightTogether(parts: found.map(\.weight))
        guard let all = Weight.words(sum) else {
            // Where nothing at all is known, the row for the whole says so once.
            return weightClaim(sum: whole) == .nothing ? nil : material.map { "\($0), weight not known" } ?? "No material given"
        }
        let isAlike = found.count > 1 && found.allSatisfy { $0.weight == first.weight }
        let weight = isAlike ? "\(Weight.words(weightTogether(parts: [first.weight])) ?? all) each" : found.count > 1 ? "\(all) together" : all
        return [material, weight].compactMap(\.self).joined(separator: ", ")
    }

    /// For the assistant.
    var report: String {
        var lines = ["Weight: \(words). \(reservation ?? "Every part is counted, by the weight it gives or the material it states.")"]
        if weightClaim(sum: whole) != .nothing {
            let most = 40
            lines += parts.prefix(most).map { part in
                let weight = Weight.words(weightTogether(parts: [part.weight])) ?? "weight not known"
                return "- \(part.name ?? "The model"): \(part.said ?? (part.isGiven ? "weight given" : "no material given")), \(weight)"
            }
            if parts.count > most { lines.append("- and \(parts.count - most) more") }
        }
        return lines.joined(separator: "\n")
    }
}
