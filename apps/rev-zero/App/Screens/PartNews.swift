import RevZeroCore
import SwiftUI

/// What there is to know of the parts from the catalogue, above everything else in the list: those that are not built, with what
/// can be done about each, and those that the catalogue has newer. Nothing changes before the person says so.
struct PartNews: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @State private var isBusy = false
    /// The one that is set to something that fits.
    @State private var setting: Setting?

    private struct Setting: Identifiable {
        let item: SceneItem
        let pick: PartsPick
        var id: String { item.item }
    }

    var body: some View {
        let state = document.partsState
        if !state.troubles.isEmpty {
            Section { ForEach(state.troubles.indices, id: \.self) { trouble(state.troubles[$0]) } } header: { Text("Not built").systemWords(on: .page, as: .detail) }
                .listRowBackground(Color.clear)
                .disabled(isBusy)
                .sheet(item: $setting) { setting in
                    NavigationStack { PartSheet(document: document, pick: setting.pick, item: setting.item) { self.setting = nil }.closes { self.setting = nil } }
                        .frame(minWidth: ThisDevice.isMac ? 460 : nil, minHeight: ThisDevice.isMac ? 540 : nil)
                }
        }
        if !state.offers.isEmpty || document.updatedPart != nil {
            Section {
                if let title = document.updatedPart { taken(title) }
                ForEach(state.offers, id: \.parts, content: offer)
            } header: { Text("Newer in the catalogue").systemWords(on: .page, as: .detail) }
                .listRowBackground(Color.clear)
                .disabled(isBusy)
        }
    }

    private func trouble(_ trouble: PartsTrouble) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: Theme.gap) {
                Image(systemName: "exclamationmark.triangle.fill").warningSign(beside: .name).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(trouble.name).styled(.name)
                    ForEach(trouble.words, id: \.self) { Text($0).styled(.detail) }
                }
            }
            .accessibilityElement(children: .combine)
            if !trouble.remedies.isEmpty {
                // One below the other when the words are large.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: Theme.gap) { remedies(trouble) }
                    VStack(alignment: .leading, spacing: Theme.gap) { remedies(trouble) }
                }
            }
        }
        .padding(.vertical, 4)
    }

    private func remedies(_ trouble: PartsTrouble) -> some View {
        ForEach(trouble.remedies, id: \.self) { remedy in
            Button(Self.title(of: remedy, for: trouble), role: remedy == .takeAway ? .destructive : nil) {
                if remedy == .set { set(trouble) } else { change { await document.putRight(trouble, by: remedy) } }
            }
            .buttonStyle(.bordered) // NATIVE
            .frame(minHeight: Theme.target)
            .accessibilityHint(trouble.name)
        }
    }

    private static func title(of remedy: PartRemedy, for trouble: PartsTrouble) -> String {
        switch remedy {
        case .set: "Choose again"
        case .putBack: "Put back"
        case .makeYours: "Make it yours"
        // With others it goes to a newer state together with them.
        case .take: trouble.takes.count > 1 ? "Update" : "Add again"
        case .takeAway: "Take away"
        }
    }

    private func offer(_ offer: PartsOffer) -> some View {
        HStack(spacing: Theme.gap) {
            VStack(alignment: .leading, spacing: 1) {
                Text(offer.title).styled(.name)
                if let detail = offer.detail { Text(detail).styled(.detail) }
            }
            Spacer(minLength: 0)
            Button("Update") { change { await document.update(offer) } }
                .buttonStyle(.bordered) // NATIVE
                .frame(minHeight: Theme.target)
                .accessibilityLabel("Update \(offer.title)")
        }
        .frame(minHeight: Theme.target)
    }

    /// Until something else is changed.
    private func taken(_ title: String) -> some View {
        HStack(spacing: Theme.gap) {
            VStack(alignment: .leading, spacing: 1) {
                Text(title).styled(.name)
                Text("Updated").styled(.detail)
            }
            Spacer(minLength: 0)
            Button("Undo") { change { await document.undo(); return nil } }
                .buttonStyle(.bordered) // NATIVE
                .frame(minHeight: Theme.target)
                .accessibilityLabel("Undo the update of \(title)")
        }
        .frame(minHeight: Theme.target)
    }

    private func set(_ trouble: PartsTrouble) {
        guard let item = document.thing(of: trouble) else { return }
        // Those of its values that fit are kept, and the part's own stand in the place of the others.
        setting = Setting(item: item, pick: PartsPick(part: trouble.part, kind: "", title: trouble.name, values: item.values))
    }

    private func change(_ change: @escaping () async -> String?) {
        isBusy = true
        Task {
            if let problem = await change() { app.problem = problem }
            isBusy = false
        }
    }
}

/// Parts that an idea and what it was started from have both changed, each in its own way. The person says for each which to go on
/// with, because the two cannot be mixed.
struct PartQuestions: View {
    let questions: [PartsAsked]
    /// Whose the others are.
    let idea: String
    let done: ([PartsChoice]) -> Void
    @Environment(\.dismiss) private var dismiss
    /// Those that stay as they are here. Whoever uses an idea mostly wants what it has.
    @State private var mine: Set<Int> = []

    var body: some View {
        NavigationStack {
            List { // NATIVE
                ForEach(questions.indices, id: \.self) { place in
                    let question = questions[place], isMine = mine.contains(place)
                    Section {
                        choice("As it is here", isTaken: isMine) { mine.insert(place) }
                        choice("As “\(idea)” has it", isTaken: !isMine) { mine.remove(place) }
                    } header: {
                        Text(question.title).systemWords(on: .page, as: .detail)
                    } footer: {
                        if let left = isMine ? question.mine : question.theirs { Text(left).footnote() }
                    }
                }
            }
            .page("Both changed these")
            .closes { dismiss() }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                Button {
                    dismiss()
                    done(questions.enumerated().flatMap { place, question in question.parts.map { PartsChoice(part: $0, isMine: mine.contains(place)) } })
                } label: {
                    Text("Use the idea").styled(.action, .filled).frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.borderedProminent) // NATIVE
                .buttonBorderShape(.capsule)
                .padding(.horizontal, Theme.pad)
                .padding(.vertical, 8)
                .overPaper()
            }
        }
        .frame(minWidth: ThisDevice.isMac ? 460 : nil, minHeight: ThisDevice.isMac ? 360 : nil)
    }

    private func choice(_ title: String, isTaken: Bool, take: @escaping () -> Void) -> some View {
        Button(action: take) {
            HStack(spacing: Theme.gap) {
                Image(systemName: isTaken ? "checkmark.circle.fill" : "circle").styled(.words, isTaken ? .usual : .back)
                Text(title).styled(.name)
                Spacer(minLength: 0)
            }
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isTaken ? .isSelected : [])
        .listRowBackground(Theme.card)
    }
}
