import RevZeroCore
import SwiftUI

/// How a part is made, in a button that opens the choice. The core says which way counts (`partWay`).
struct WayMenu: View {
    /// How it is made, and how it would be if the person had picked nothing.
    let way: PartWay?
    let usual: PartWay?
    @Binding var picked: PartWay?

    var body: some View {
        MenuButton {
            Picker("How it is made", selection: $picked) {
                Text(usual.map { "As designed: \($0.inWords)" } ?? "As designed").tag(PartWay?.none)
                ForEach(PartWay.all, id: \.self) { Label($0.title, systemImage: $0.symbol).tag(PartWay?.some($0)) }
            }
            .pickerStyle(.inline)
        } label: {
            HStack(spacing: 6) {
                Text(way?.title ?? "How is it made?").styled(.choice)
                Image(systemName: "chevron.up.chevron.down").mark(beside: .choice)
            }
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
    }
}

nonisolated extension PartWay {
    static let all: [PartWay] = [.printing, .resin, .sheetMetal, .machining, .woodworking, .bought]

    /// The design whose rules are for it. What is bought has none.
    var goal: DesignGoal? { DesignGoal(rawValue: partWayWord(way: self)) }

    var title: String { inWords.prefix(1).uppercased() + inWords.dropFirst() }
    var symbol: String { goal?.symbol ?? "cart" }

    /// Within a line: "3D printed".
    var inWords: String {
        switch self {
        case .printing: "3D printed"
        case .resin: "resin printed"
        case .sheetMetal: "sheet metal"
        case .machining: "CNC machined"
        case .woodworking: "made of timber"
        case .bought: "bought"
        }
    }
}

extension AppModel {
    /// What a project is designed for.
    func rule(of project: Project?) -> Design { (project?.design ?? usualDesign).rule }

    /// How the parts of the open model are made, as far as the project says.
    func ways(in document: ModelDocument?) -> Ways { Ways(design: rule(of: document?.about), picked: document?.picked ?? [:]) }

    /// The same of a version that an agent has read.
    func ways(in reading: ModelPage.Reading) -> Ways { Ways(design: rule(of: reading.project), picked: reading.plain.picked) }

    /// Say something of the parts of a model, or of who makes and sells them. What comes back is why not.
    func say(_ edits: [BomEdit], in document: ModelDocument) async -> String? { await document.say(edits, designedFor: rule(of: document.about)) }

    /// Have parts made in a way, or, without one, as their model or the project says.
    func make(_ names: some Sequence<String>, by way: PartWay?, in document: ModelDocument) async -> String? {
        await say([BomEdit(of: .pieces(names: Array(names)), word: "way", value: way.map { partWayWord(way: $0) })], in: document)
    }

    /// What the person picked for single parts, for the assistant.
    func pickedBrief(in document: ModelDocument?) -> String? {
        guard let picked = document?.picked, !picked.isEmpty else { return nil }
        let lines = Dictionary(grouping: picked.keys) { bomTitle(about: $0) }.sorted { $0.key < $1.key }.prefix(20).map { title, parts in
            "\(title.isEmpty ? "the model" : title): \(Set(parts.compactMap { picked[$0].map { partWayWord(way: $0) } }).sorted().joined(separator: " and "))"
        }
        return "The project says how these parts are made, and that holds whatever the model or the project says: \(lines.joined(separator: "; ")). Saying so changes no shape. When you next change such a part, shape it for its way."
    }

    /// The ways that parts have beside the project's own, and that have rules of their own.
    func otherWays(in document: ModelDocument?) -> [DesignGoal] {
        guard let document else { return [] }
        let ways = Array(document.picked.values) + Set((document.scene?.build.instances ?? []).compactMap(\.made))
        return DesignGoal.allCases.filter { isDesignOfSome(goal: $0.rule, design: rule(of: document.about), ways: ways) }
    }
}

extension ModelPage.Reading {
    /// Whether any part of it is looked at for what would go wrong when it is made.
    func isJudged(for ways: Ways) -> Bool {
        makingIsJudged(design: ways.design, ways: Array(ways.picked.values) + Set((build?.instances ?? []).compactMap(\.made)))
    }
}
