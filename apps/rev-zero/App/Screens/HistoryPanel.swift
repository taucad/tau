import RevZeroCore
import SwiftUI

/// Every step of the model, and the ideas that were started from it.
///
/// A tap on a step shows the model as it was then, above the panel. Nothing changes by that. From there the person goes
/// back to it, which is a step like any other, or starts an idea from it.
struct HistoryPanel: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @State private var past = ScenePast()
    @State private var isNaming = false
    @State private var name = ""
    /// The idea that was to be used, and what it and the one it goes into have both changed.
    @State private var clash: Clash?
    /// The same for parts, which are chosen one by one.
    @State private var parting: Parting?

    private struct Clash {
        let view: SceneViewed
        let things: [SceneThing]
        let parts: [PartsChoice]
    }
    private struct Parting: Identifiable {
        let view: SceneViewed
        let questions: [PartsAsked]
        var id: String { view.view }
    }

    var body: some View {
        List { // NATIVE
            if document.isFixed || document.sight != nil { Section { looking.listRowBackground(Color.clear) } }
            if past.views.count > 1 {
                Section {
                    ForEach(open, id: \.view, content: idea)
                } header: {
                    HStack {
                        Text("Ideas").systemWords(on: .rows, as: .detail)
                        Spacer()
                        if open.count > 1 {
                            Button("Compare", systemImage: "rectangle.split.2x1") { app.isComparing = true }
                                .styled(.action).textCase(nil).frame(minHeight: Theme.target)
                        }
                    }
                }
            }
            Section {
                ForEach(past.steps, id: \.version, content: step)
            } header: {
                HStack {
                    Text("Steps").systemWords(on: .rows, as: .detail)
                    Spacer()
                    // What is looked at has the same button above.
                    if !document.isFixed, document.sight == nil {
                        Button("Start an idea", systemImage: "arrow.triangle.branch", action: askName)
                            .styled(.action).textCase(nil).frame(minHeight: Theme.target)
                    }
                }
            }
            if !ended.isEmpty { Section { ForEach(ended, id: \.view, content: idea) } header: { Text("Used or put away").systemWords(on: .rows, as: .detail) } }
        }
        .plainRows(underBar: false)
        .surface(.rows)
        // What is on the screen, and every change of it, wherever it came from.
        .task(id: document.version + document.view) { past = await document.past() }
        #if os(iOS)
        .fullScreenCover(isPresented: Bindable(app).isComparing) { ComparePage(document: document).environment(app).preferredColorScheme(app.appearance.scheme) } // NATIVE
        #else
        // A Mac has no pages over the whole window. The sheet has room for two or three beside each other.
        .sheet(isPresented: Bindable(app).isComparing) { ComparePage(document: document).environment(app).frame(width: 900, height: 640) } // NATIVE
        #endif
        .alert("Start an idea", isPresented: $isNaming) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Start") {
                let version = document.isLook ? document.version : nil
                turn { await document.startIdea(named: name.isEmpty ? usualName : name, from: version) }
            }
        } message: {
            Text("You go on in a copy. What you have now stays as it is, and you can use the idea or put it away.")
        }
        .confirmationDialog("Both were changed", isPresented: Binding(get: { clash != nil }, set: { if !$0 { clash = nil } }), titleVisibility: .visible, presenting: clash) { clash in // NATIVE
            Button("Use the idea’s") { use(clash.view, asked: clash.things, parts: clash.parts) }
            Button("Cancel", role: .cancel) {}
        } message: { clash in
            Text("\(document.words(for: clash.things)) changed in the idea and in what it was started from. Undo in “\(title(ofView: target(of: clash.view)))” brings yours back.")
        }
        .sheet(item: $parting) { parting in
            PartQuestions(questions: parting.questions, idea: title(of: parting.view)) { use(parting.view, parts: $0) }
        }
    }

    private var open: [SceneViewed] { past.views.filter { $0.end == nil } }
    private var ended: [SceneViewed] { past.views.filter { $0.end != nil } }
    private var usualName: String { "Idea \(past.views.count)" }

    private func turn(_ change: @escaping () async -> Void) {
        Task {
            await change()
            past = await document.past()
        }
    }

    private func askName() {
        name = usualName
        isNaming = true
    }

    // MARK: - Looking

    /// What can be done with what is only looked at.
    private var looking: some View {
        VStack(alignment: .leading, spacing: Theme.gap) {
            Text(document.sight != nil ? "This is what the assistant saw. Nothing has changed." : document.isLook ? "This is how it was. Nothing has changed." : "This idea is put away, so it cannot be changed.").styled(.words, .back)
            // One below the other when the words are large.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Theme.gap) { choices }
                VStack(alignment: .leading, spacing: Theme.gap) { choices }
            }
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder private var choices: some View {
        if document.isLook, past.canGoBack, current?.end == nil {
            Button("Go back to this") { turn { await document.goBack(to: document.version) } }.buttonStyle(.borderedProminent).tint(Theme.accent).foregroundStyle(Theme.canvas)
        }
        Button("Start an idea") { askName() }.buttonStyle(.bordered)
        Button("Newest") { turn { await document.goOn() } }.buttonStyle(.bordered)
    }

    private var current: SceneViewed? { past.views.first { $0.view == document.view } }

    // MARK: - Ideas

    private func title(of view: SceneViewed) -> String { view.name ?? "Main" }

    private func title(ofView view: String) -> String { past.views.first { $0.view == view }.map(title) ?? "Main" }

    private func idea(_ view: SceneViewed) -> some View {
        let isHere = view.view == document.view
        return HStack(spacing: Theme.gap) {
            Button { turn { await document.show(view.view) } } label: {
                HStack(spacing: Theme.gap) {
                    Image(systemName: isHere ? "checkmark.circle.fill" : "circle").styled(.words, isHere ? .usual : .back)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(title(of: view)).styled(.name)
                        if let words = workers(in: view) ?? origin(of: view) { Text(words).styled(.detail) }
                    }
                    Spacer(minLength: 0)
                }
                .frame(minHeight: Theme.target)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(isHere ? .isSelected : [])
            if view.name != nil {
                Menu("What to do with \(title(of: view))", systemImage: "ellipsis") {
                    Button("Use this idea", systemImage: "arrow.triangle.merge") { use(view) }
                    if view.end == nil { Button("Put away", systemImage: "archivebox") { turn { await document.putAway(view.view) } } }
                }
                .labelStyle(.iconOnly)
                .frame(minWidth: Theme.target, minHeight: Theme.target)
            }
        }
        .listRowBackground(Color.clear)
    }

    /// Who works in it now, whatever is on the screen.
    private func workers(in view: SceneViewed) -> String? {
        let names = app.agent.workers(in: view.view)
        return names.isEmpty ? nil : "\(names.formatted(.list(type: .and))) at work"
    }

    private func origin(of view: SceneViewed) -> String? {
        switch view.end {
        case .givenUp: "Put away"
        case .takenInto(let into): "Used in \(title(ofView: into))"
        case nil: view.name == nil ? nil : "Started from \(title(ofView: view.from))"
        }
    }

    /// `asked` is what the person was told of and takes the idea's for. Anything else is asked about first.
    private func use(_ view: SceneViewed, asked: [SceneThing] = [], parts: [PartsChoice] = []) {
        turn {
            guard case .conflict(let things) = await document.use(view.view, parts: parts) else { return }
            if parts.isEmpty, asked.isEmpty {
                let questions = await document.partQuestions(in: view.view)
                guard questions.isEmpty else { return parting = Parting(view: view, questions: questions) }
            }
            if things.allSatisfy(asked.contains) { _ = await document.use(view.view, regardless: true, parts: parts) } else { clash = Clash(view: view, things: things, parts: parts) }
        }
    }

    /// The nearest one up its line that goes on, which takes it in.
    private func target(of view: SceneViewed) -> String {
        var place = view.from
        while let above = past.views.first(where: { $0.view == place }), let end = above.end {
            place = if case .takenInto(let taken) = end { taken } else { above.from }
        }
        return place
    }

    // MARK: - Steps

    private func step(_ step: SceneStep) -> some View {
        let isHere = step.isShown || step.version == document.version
        let asked = document.request(of: step)
        let changed = step.isOpening ? "How it began" : document.words(for: step.things)
        return Button { turn { await document.look(at: step.version) } } label: {
            HStack(spacing: Theme.gap) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(asked ?? changed).strikethrough(!step.counts).styled(.name, step.counts ? .usual : .back).lineLimit(2)
                    Text(details(of: step, changed: asked == nil ? nil : changed)).styled(.detail).lineLimit(1)
                }
                Spacer(minLength: 0)
                if isHere { Image(systemName: "eye").styled(.words, .back).accessibilityHidden(true) }
            }
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isHere ? .isSelected : [])
        .accessibilityHint("Shows the model as it was then")
        .listRowBackground(Color.clear)
    }

    private func details(of step: SceneStep, changed: String?) -> String {
        let who = step.isOpening ? nil : step.agents.isEmpty ? "You" : step.agents.formatted(.list(type: .and))
        return [who, changed, step.counts ? nil : "Taken back"].compactMap(\.self).joined(separator: " · ")
    }
}

extension ModelInWords {
    /// What the person said, for a step that an agent made for it.
    func request(of step: SceneStep) -> String? {
        guard !step.agents.isEmpty else { return nil }
        return project.chat.first { SceneAuthor.token(of: $0.id) == step.request }?.text
    }

    /// What was changed, in the words of the other panels.
    func words(for things: [SceneThing]) -> String {
        var names: [String] = []
        for thing in things {
            let name = switch thing {
            case .file(let path) where path.hasPrefix("parts/"): "Parts"
            case .file(PartFacts.file): "Who makes the parts"
            case .file, .start: "Shape"
            case .value(let name): parameterTitle(name: name)
            case .items: "What is there"
            case .item(let item, _): items.first { $0.item == item }.map(title(of:)) ?? "Something that is gone"
            }
            if !names.contains(name) { names.append(name) }
        }
        return names.count > 3 ? "\(names.prefix(2).joined(separator: ", ")) and \(names.count - 2) more" : names.formatted(.list(type: .and))
    }
}
