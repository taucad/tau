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
        .accessibilityElement(children: .combine)
    }
}

extension View {
    /// Weighs the model while its parts are in sight, and again after every change.
    func weighs(_ document: ModelDocument) -> some View {
        task(id: document.scene?.id) { await document.weigh() }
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

    private static func number(_ value: Double) -> String { value.formatted(.number.precision(.fractionLength(0...2))) }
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
        if whole.assumed > 0 { said.append("The material of \(whole.assumed == 1 ? "one part" : "\(whole.assumed) parts") is assumed.") }
        return said.isEmpty ? nil : said.joined(separator: " ")
    }

    var named: [String: WeighedPart] {
        parts.reduce(into: [:]) { named, part in if let name = part.name { named[name] = part } }
    }

    private func count(_ parts: UInt32) -> String { parts == 1 ? "One part is" : "\(parts) parts are" }

    /// The line under the name of a part, or of all its copies: "Steel, 8.1 g each".
    /// `named` has the parts by name, for a caller with many lines.
    func line(of names: [String], in named: [String: WeighedPart]) -> String? {
        let found = names.compactMap { named[$0] }
        guard let first = found.first else { return nil }
        let material = found.allSatisfy { $0.material == first.material } ? first.material : nil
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
        var lines = ["Weight: \(words). \(reservation ?? "Every part is counted, by the material it states.")"]
        if weightClaim(sum: whole) != .nothing {
            let most = 40
            lines += parts.prefix(most).map { part in
                let weight = Weight.words(weightTogether(parts: [part.weight])) ?? "weight not known"
                return "- \(part.name ?? "The model"): \(part.material ?? "no material given"), \(weight)"
            }
            if parts.count > most { lines.append("- and \(parts.count - most) more") }
        }
        return lines.joined(separator: "\n")
    }
}
