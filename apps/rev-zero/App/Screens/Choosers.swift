import RevZeroCore
import SwiftUI

/// Something the composer can open a list of.
enum Chooser { case model, design, kernel, team }

/// Whom a model is chosen for: new projects, a project's coordinator, its new threads, all its threads, or one of them.
struct ModelScope {
    let app: AppModel
    /// `nil` for new projects.
    let project: UUID?
    var recipient: AgentBar.Recipient?
    /// Given where the list is about more or less than what it usually is in this place.
    var scope: SwitchScope?
    /// It is in the project's settings and not in the conversation.
    var isInSettings = false

    var own: Project? { project.flatMap { app.about($0) } }
    private var says: ProjectChoice { app.models.choices(app.content.pack, in: own) }
    /// The one model that everything here has to take, if the person said so.
    var only: String? { own == nil || says.only.isEmpty ? nil : says.only }
    /// Whether the list is about that one.
    var isAboutOnly: Bool { recipient == nil && !isInSettings && only != nil && scope != .project && scope != .started }
    /// Whether it is about the threads, or the workers, that are started from now on.
    var isAboutNew: Bool { recipient == nil && own != nil && scope == .started }
    /// Whether the project has two: the coordinator's model and that of new threads.
    var hasTwo: Bool { own.map(app.hasStartedModel) ?? false }
    /// Whether the assistant does nothing but lead here, and so always thinks as little as it can.
    var onlyLeads: Bool { recipient == nil && !isAboutNew && own.map { app.team(of: $0).topology?.isLed == true } ?? false }
    private var now: ChoiceNow { choiceNow(project: says, thread: recipient?.session.ownChoice ?? threadChoiceInitial()) }

    /// Whether something was chosen here. New threads otherwise start with the coordinator's.
    var isOwn: Bool { !isAboutNew || says.started != nil }
    /// What has the tick. `nil` is Auto.
    var choice: String? {
        if let recipient { return recipient.session.ownChoice.chosen.flatMap { $0.isEmpty ? nil : $0 } }
        let model = isAboutNew ? says.started ?? says.usual : isAboutOnly ? says.only : says.usual
        return model.isEmpty ? nil : model
    }
    var inUse: String {
        if isAboutNew, let choice { return choice }
        return now.model.isEmpty ? recipient.map { $0.team.pick(for: $0.session).model } ?? app.models.inUse(app.content.pack, in: own) : now.model
    }
    var effort: Effort { recipient.map { $0.team.pick(for: $0.session).effort } ?? app.models.effort(in: app.content.pack, for: inUse, of: own) }
    /// Whether a project's settings have the app's default here.
    var hasDefaultEffort: Bool { isInSettings && own != nil && app.models.effortKept(in: own) == app.models.effortKept(in: nil) }
    /// What the composer calls it.
    var title: String {
        if let recipient { return recipient.team.modelTitle(of: recipient.session) }
        return only.map { "Only \(app.models.title(of: $0))" } ?? app.models.title(of: now.model)
    }
    /// A thread goes nowhere the person did not allow, and does not run on this device.
    var models: [AssistantModel] { recipient == nil && !isAboutNew ? app.models.models : app.models.models.filter { app.models.mayReceive($0.id) } }

    /// The heading over the list.
    var heading: String {
        if let recipient { return "Model in this \(recipient.team.word.one)" }
        if isAboutOnly { return "Only model in every \(app.agent.team?.word.one ?? "thread")" }
        if isAboutNew { return "Model of new \(words.many)" }
        return own == nil ? "Model for new projects" : hasTwo ? "Coordinator’s model" : "Model in this project"
    }

    /// `nil` is Auto.
    func choose(_ model: String?) {
        if let recipient, let project {
            _ = app.switchModel(model ?? "", .one, in: project, of: recipient.session, askedIn: recipient.session.id)
        } else {
            app.choose(model, for: project, scope: scope ?? (isInSettings ? .project : nil), isInConversation: !isInSettings)
        }
    }

    func choose(_ effort: Effort) {
        guard let recipient else { return app.choose(effort, for: project) }
        recipient.team.choose(effort.rawValue, for: recipient.session)
    }

    /// New threads start with the coordinator's model again.
    func followCoordinator() {
        if let project { _ = app.switchModel(nil, .started, in: project) }
    }

    /// What the agents that do the work are called here.
    var words: TeamWords { TeamWords(for: app.team(of: own)) }
}

/// The models that can answer, how hard they think, and the older models a page further.
struct ModelChooser: View {
    private enum Page: Hashable { case effort, more, device(String) }

    /// The project it chooses for. `nil` for new projects.
    let project: UUID?
    /// The thread it chooses for.
    var recipient: AgentBar.Recipient?
    /// As in `ModelScope`.
    var scope: SwitchScope?
    var isInSettings = false
    /// A model was tapped, also the one that there is already.
    var picked: (() -> Void)?
    let close: () -> Void
    @Environment(AppModel.self) private var app
    /// In a conversation the list is about the coordinator first, and can be turned to new threads.
    #if DEBUG
    @State private var isAboutNew = Demo.view == "threads-model-new"
    @State private var path: [Page] = Demo.view == "effort" ? [.effort] : Demo.view == "more-models" ? [.more] : []
    #else
    @State private var isAboutNew = false
    @State private var path: [Page] = []
    #endif

    var body: some View {
        NavigationStack(path: $path) {
            List { // NATIVE
                if recipient != nil, let only = what.only {
                    Section {
                        ChoiceRow(title: "Only \(app.models.title(of: only))", isOn: true, isPaused: true) {}.listRowInsets(EdgeInsets())
                    } footer: {
                        Text("Every \(recipient?.team.word.one ?? "thread") asks this one. Change that in the project’s settings, or pick a model for this one alone.").footnote()
                    }
                }
                if recipient == nil, scope == nil, !isInSettings, what.only == nil, what.hasTwo {
                    Section {
                        Picker("Whose model", selection: $isAboutNew) {
                            Text("Coordinator").tag(false)
                            Text("New \(what.words.many)").tag(true)
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                    }
                }
                if what.isAboutNew {
                    Section {
                        ChoiceRow(title: "Same as the coordinator", detail: coordinators, symbol: "equal", isOn: !what.isOwn) {
                            what.followCoordinator()
                            done()
                        }
                        .listRowInsets(EdgeInsets())
                    } footer: {
                        Text("Each one keeps the model it starts with. Those you have stay as they are.").footnote()
                    }
                }
                Section {
                    ChoiceRow(title: "Auto", detail: automatic, symbol: "sparkles", isOn: what.isOwn && what.choice == nil) {
                        what.choose(nil as String?)
                        done()
                    }
                    .listRowInsets(EdgeInsets())
                } footer: {
                    // Offline since the app was installed.
                    if app.models.models.isEmpty { Text("Tau’s models appear when you are online.").footnote() }
                }
                ModelRows(scope: what, models: what.models.filter { $0.recommended == true || $0.id == inUse }, done: done)
                if !what.onlyLeads, !app.models.levels(of: inUse).isEmpty {
                    Section {
                        NavigationLink(value: Page.effort) {
                            HStack {
                                Text("Effort")
                                Spacer()
                                if !what.hasDefaultEffort, what.effort == app.models.usualEffort(app.content.pack) { Badge("Recommended") }
                                Text(settingWords(what.effort.title, isDefault: what.hasDefaultEffort)).styled(.words, .back)
                            }
                            .systemWords(on: .page)
                        }
                    }
                }
                if !others.isEmpty {
                    Section { NavigationLink("More models", value: Page.more).systemWords(on: .page) }
                }
                if recipient == nil, !what.isAboutNew, !onDevice.isEmpty { DeviceModelGroup(models: onDevice, scope: what, done: done, open: showDevice) }
            }
            .choices(what.heading, isFirst: true)
            .modifier(LeavesSheet(done: close))
            .navigationDestination(for: Page.self) { page in
                switch page {
                case .effort: EffortChooser(scope: what)
                case .more: List { ModelRows(scope: what, models: others, done: done) }.choices("More models") // NATIVE
                case .device(let id): DeviceModelsPage(focus: id)
                }
            }
        }
        .task {
            await app.models.refresh()
            await app.deviceModels.refresh()
        }
        #if os(macOS)
        .frame(minWidth: 380, minHeight: 420)
        #endif
    }

    /// About a model on this device.
    private func showDevice(_ id: String) {
        #if os(macOS)
        // Its page is in the window of the settings already.
        close()
        app.settingsPage = .models
        app.showsSettings = true
        #else
        path.append(.device(id))
        #endif
    }

    private var what: ModelScope { ModelScope(app: app, project: project, recipient: recipient, scope: isAboutNew ? .started : scope, isInSettings: isInSettings) }

    private func done() {
        close()
        picked?()
    }

    private var coordinators: String { app.models.title(of: app.models.choices(app.content.pack, in: what.own).usual) }
    private var automatic: String {
        "Picks a model for each request" + (app.models.last.map { ". Last: \(app.models.name(of: $0))" } ?? "")
    }
    private var inUse: String { what.inUse }
    private var onDevice: [AssistantModel] { app.deviceModels(chosen: what.choice) }
    private var others: [AssistantModel] { what.models.filter { $0.recommended != true && $0.id != inUse } }
}

/// One section for each maker.
private struct ModelRows: View {
    let scope: ModelScope
    let models: [AssistantModel]
    let done: () -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        ForEach(makers(first: scope.inUse), id: \.self) { maker in
            Section {
                ForEach(models.filter { $0.provider.name == maker }) { model in
                    let pause = app.content.pack.pause(of: model.id)
                    ChoiceRow(title: model.name, detail: pause?.reason ?? model.line, isOn: scope.isOwn && model.id == scope.choice, isPaused: pause != nil) {
                        scope.choose(model.id)
                        done()
                    }
                    .listRowInsets(EdgeInsets())
                }
            } header: {
                Text(maker).systemWords(on: .page, as: .detail)
            }
        }
    }

    /// In the order of the list, with the maker of the model in use first and those that cannot answer now last.
    private func makers(first id: String) -> [String] {
        let first = models.first { $0.id == id }?.provider.name
        let makers = models.reduce(into: first.map { [$0] } ?? []) { makers, model in
            if !makers.contains(model.provider.name) { makers.append(model.provider.name) }
        }
        let pack = app.content.pack
        let isPaused = Dictionary(grouping: models, by: \.provider.name).mapValues { $0.allSatisfy { pack.pause(of: $0.id) != nil } }
        return makers.filter { isPaused[$0] != true } + makers.filter { isPaused[$0] == true }
    }
}

/// How hard the model in use thinks. Only what it accepts is listed.
private struct EffortChooser: View {
    let scope: ModelScope
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    private var isAutomatic: Bool { scope.choice == nil }

    var body: some View {
        let pack = app.content.pack
        List { // NATIVE
            Section {
                ForEach(app.models.levels(of: scope.inUse)) { level in
                    Button {
                        scope.choose(level)
                        dismiss()
                    } label: {
                        HStack {
                            Text(level.title)
                            if level == app.models.usualEffort(pack) { Badge("Recommended") }
                            if level == .max { Badge("Uses much more", isWarning: true) }
                            Spacer()
                            if level == scope.effort { Image(systemName: "checkmark").styled(.action) }
                        }
                        .systemWords(on: .page)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(level == scope.effort ? .isSelected : [])
                }
            } footer: {
                Text("Higher effort means more thorough answers, but takes longer and uses your limits faster." + (isAutomatic ? " Until you pick another level, Auto asks for less when the work is quick." : "")).footnote()
            }
        }
        .choices("Effort")
    }
}

/// A word about a choice, beside its name.
private struct Badge: View {
    let text: String
    let isWarning: Bool

    init(_ text: String, isWarning: Bool = false) {
        self.text = text
        self.isWarning = isWarning
    }

    var body: some View {
        HStack(spacing: 4) {
            if isWarning { Image(systemName: "exclamationmark.triangle") }
            Text(text)
        }
        .styled(isWarning ? .choice : .detail)
        .padding(.horizontal, 10).padding(.vertical, 4)
        .background(isWarning ? Theme.warning.opacity(0.25) : Theme.fill, in: .capsule)
    }
}

private extension View {
    /// A page of choices in a sheet or a card. `isFirst` is whether there is none before it.
    func choices(_ title: String, isFirst: Bool = false) -> some View {
        scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .titled(title, isFirst: isFirst)
    }
}

/// On a Mac a click beside a card is enough, and a button would stand in the bar of the window.
private struct LeavesSheet: ViewModifier {
    let done: () -> Void
    @Environment(\.isCard) private var isCard

    func body(content: Content) -> some View {
        if ThisDevice.isMac, isCard { content } else { content.closes(done) }
    }
}

/// What models are designed for: of the open project, or of every new one.
struct DesignChooser: View {
    let done: () -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        ChoiceList {
            ChoiceHeader(app.document == nil ? "Design new projects for" : "Design this project for")
            DesignRows(done: done)
            if let document = app.document, !document.isEmpty {
                Text("The model stays as it is until your next request.")
                    .styled(.detail)
                    .padding(.horizontal, Theme.pad).padding(.vertical, 8)
            }
        }
    }
}

private struct DesignRows: View {
    let done: () -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        ForEach(DesignGoal.allCases) { design in
            ChoiceRow(title: design.title, detail: design.detail, symbol: design.symbol, isOn: design == app.design) {
                app.design = design
                done()
            }
            .listRowInsets(EdgeInsets())
        }
    }
}

/// How new models are made.
struct KernelChooser: View {
    let done: () -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        ChoiceList {
            ChoiceHeader("Kernel for new models")
            KernelRows(done: done)
            if let document = app.document, !document.isEmpty {
                Text("This project keeps the kernel it is made with\(document.about.kernel.map { ", \($0.title)" } ?? "").")
                    .styled(.detail)
                    .padding(.horizontal, Theme.pad).padding(.vertical, 8)
            }
        }
    }
}

private struct KernelRows: View {
    let done: () -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        ForEach(Kernel.allCases) { kernel in
            ChoiceRow(title: kernel.title, detail: kernel.detail, symbol: kernel.symbol, isOn: kernel == app.kernel) {
                app.kernel = kernel
                done()
            }
            .listRowInsets(EdgeInsets())
        }
    }
}

/// How the assistant shares out its work.
struct TeamChooser: View {
    let done: () -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        ChoiceList {
            ChoiceHeader(app.document == nil ? "Team for new projects" : "Team in this project")
            TeamRows(choice: Binding(get: { app.team }, set: { app.team = $0 }), done: done)
            TeamNote().padding(.horizontal, Theme.pad).padding(.vertical, 8)
        }
    }
}

/// The same as a page.
struct TeamPage: View {
    @Binding var choice: TeamChoice
    let done: () -> Void

    var body: some View {
        List { // NATIVE
            Section { TeamRows(choice: $choice, done: done) } footer: { TeamNote().footnote() }
        }
        .page("Team")
    }
}

private struct TeamRows: View {
    @Binding var choice: TeamChoice
    let done: () -> Void

    var body: some View {
        ForEach(TeamChoice.allCases) { team in
            ChoiceRow(title: team.title, detail: team.detail, picture: team.picture, isOn: team == choice) {
                choice = team
                done()
            }
            .listRowInsets(EdgeInsets())
        }
    }
}

private struct TeamNote: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        Text(app.models.isPrivate(app.content.pack, in: app.document?.about) ? "A model on this \(ThisDevice.name) always works alone." : "More help costs more for each request.")
            .styled(.detail)
    }
}

/// A short list in a card beside the button that opened it.
// CUSTOM: a system menu cannot say why a row is off, and gives a description one line.
private struct ChoiceList<Content: View>: View {
    @ViewBuilder let content: Content
    @State private var height: CGFloat = 200

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) { content }
                .padding(.vertical, 8)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(width: 304, height: min(height, 480))
        .presentationCompactAdaptation(.popover) // NATIVE: a popover on a phone too
        .presentationBackground(Theme.card)
    }
}

private struct ChoiceHeader: View {
    let title: String
    init(_ title: String) { self.title = title }

    var body: some View {
        Text(title)
            .styled(.detail)
            .padding(.horizontal, Theme.pad).padding(.top, 10).padding(.bottom, 2)
            .accessibilityAddTraits(.isHeader)
    }
}

struct ChoiceRow: View {
    let title: String
    var detail: String?
    var symbol: String?
    /// In place of a symbol: a picture of the app's own.
    var picture: String?
    let isOn: Bool
    var isPaused = false
    /// It can be tapped while it cannot be used, and goes to where that is put right.
    var leads = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.gap) {
                if let symbol { Image(systemName: symbol).frame(width: 24) }
                if let picture { Image(picture).frame(width: 24) }
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).styled(.name, isPaused ? .back : .usual)
                    // A reason is never cut short.
                    if let detail { Text(detail).styled(.detail).lineLimit(isPaused ? nil : 3) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if isOn { Image(systemName: "checkmark").styled(.action) }
                if leads { Image(systemName: "chevron.right").mark(beside: .name) }
            }
            .padding(.horizontal, Theme.pad).padding(.vertical, 7)
            .frame(minHeight: Theme.target)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(isPaused && !leads)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}
