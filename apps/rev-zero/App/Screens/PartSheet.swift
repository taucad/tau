import RevZeroCore
import SwiftUI

/// One part of the catalogue: what it is, and what it comes in. Only what fits can be chosen, so whatever is seen here can be
/// added. It is a page of the catalogue, or a sheet of its own for a thing of the scene that has to be set right.
struct PartSheet: View {
    let document: ModelDocument
    let pick: PartsPick
    /// The thing that is set here, instead of one that is added.
    var item: SceneItem?
    /// Called once it is there.
    let done: () -> Void
    @State private var sheet: PartsSheet?
    /// What a finger set, until the answer is there.
    @State private var asked: [String: String] = [:]
    @State private var choosing: Task<Void, Never>?
    @State private var isComing = false
    @State private var isLost = false
    @State private var problem: String?

    var body: some View {
        Filled(pageFill(rows: sheet == nil ? 0 : 1, isLooking: !isLost), or: Vacancy("Not there", symbol: "shippingbox", words: "The catalogue does not have this part any more.")) {
            List { // NATIVE
                if let sheet {
                    Section { head(sheet) }
                    if !sheet.controls.isEmpty { Section { choices(sheet) } }
                    if !sheet.facts.isEmpty { Section { facts(sheet) } }
                }
            }
        }
        .page(pick.title, isFirst: item != nil)
        .safeAreaInset(edge: .bottom, spacing: 0) { if sheet != nil { button } }
        .alert(item == nil ? "Not added" : "Not changed", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {} message: { Text(problem ?? "") }
        .task {
            guard sheet == nil else { return }
            sheet = await PartsCatalogue.sheet(of: pick.part, with: pick.values)
            isLost = sheet == nil
        }
    }

    // MARK: - What it is

    private func head(_ sheet: PartsSheet) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            PartPicture(part: sheet.part, kind: sheet.kind, side: Theme.tile).frame(maxWidth: .infinity)
            // It follows what is chosen below, and is what stands on an order.
            if let designation = sheet.designation { Text(designation).styled(.name).monospacedDigit() }
            if !sheet.summary.isEmpty { Text(sheet.summary).styled(.words, .back) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
        .listRowBackground(Theme.card)
    }

    private func facts(_ sheet: PartsSheet) -> some View {
        ForEach(sheet.facts, id: \.self) { fact in
            LabeledContent(fact.title) {
                if let link = fact.link.flatMap(URL.init(string:)) { Link(fact.value, destination: link) } else { Text(fact.value).textSelection(.enabled) }
            }
        }
        .systemWords(on: .page)
        .listRowBackground(Theme.card)
    }

    // MARK: - What is chosen

    @ViewBuilder private func choices(_ sheet: PartsSheet) -> some View {
        ForEach(sheet.controls, id: \.name) { control in
            ValueControl(
                title: control.title ?? parameterTitle(name: control.name), detail: control.summary, unit: control.unit, shownIn: control.shownIn, control: control.control,
                literal: asked[control.name] ?? sheet.values.first { $0.name == control.name }?.literal ?? control.literal, original: control.literal,
                set: { choose($0, for: control.name) }, end: {}
            )
        }
        .listRowBackground(Theme.card)
        if let refused = sheet.refused {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: "exclamationmark.triangle").warningSign(beside: .detail).accessibilityHidden(true)
                Text(refused).styled(.detail)
            }
            .listRowBackground(Theme.card)
            .onAppear { AccessibilityNotification.Announcement(refused).post() }
        }
    }

    /// One after the other, because each goes on from what the one before it left.
    private func choose(_ literal: String, for name: String) {
        asked[name] = literal
        choosing = Task { [before = choosing] in
            await before?.value
            guard let now = sheet else { return }
            // A finger that went on has asked for something else since.
            guard asked[name] == literal else { return }
            let next = await PartsCatalogue.choose(literal, for: name, of: now.part, with: now.values)
            if let next { sheet = next }
            if asked[name] == literal { asked[name] = nil }
        }
    }

    // MARK: - The one button

    private var button: some View {
        Button { add() } label: {
            ZStack {
                Text(item == nil ? "Add" : "Use this").styled(.action, .filled).opacity(isComing ? 0 : 1)
                if isComing { Wheel() }
            }
            .frame(maxWidth: .infinity, minHeight: 32)
        }
        .buttonStyle(.borderedProminent) // NATIVE
        .buttonBorderShape(.capsule)
        .disabled(isComing)
        .padding(.horizontal, Theme.pad)
        .padding(.vertical, 8)
        .overPaper()
        .accessibilityHint(item == nil ? "Puts one beside the model" : "Builds it as chosen here")
    }

    private func add() {
        isComing = true
        Task {
            await choosing?.value
            if let sheet {
                let pick = PartsPick(sheet)
                problem = if let item { await document.set(item, to: pick) } else { await document.add(pick) }
            }
            isComing = false
            if problem == nil { done() }
        }
    }
}
