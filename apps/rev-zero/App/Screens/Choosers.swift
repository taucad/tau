import RevZeroCore
import SwiftUI

/// Something the composer can open a list of.
enum Chooser { case model, kernel, team, context }

/// The models that can answer, how hard they think, and the older models a page further.
struct ModelChooser: View {
    private enum Page: Hashable { case effort, more, device(String) }

    /// The project it chooses for. `nil` for every project without a choice of its own.
    let project: UUID?
    let done: () -> Void
    @Environment(AppModel.self) private var app
    #if DEBUG
    @State private var path: [Page] = Demo.view == "effort" ? [.effort] : Demo.view == "more-models" ? [.more] : []
    #else
    @State private var path: [Page] = []
    #endif

    var body: some View {
        NavigationStack(path: $path) {
            List { // NATIVE
                if let own {
                    Section {
                        ChoiceRow(title: "As in the settings", detail: usual, symbol: "gearshape", isOn: own.model == nil) {
                            app.followSettings(own.id)
                            done()
                        }
                        .listRowInsets(EdgeInsets())
                    }
                }
                Section {
                    ChoiceRow(title: "Auto", detail: automatic, symbol: "sparkles", isOn: isOwn && app.models.choice(app.content.pack, in: own) == nil) {
                        app.choose(nil as String?, for: project)
                        done()
                    }
                    .listRowInsets(EdgeInsets())
                } footer: {
                    // Offline since the app was installed.
                    if app.models.models.isEmpty { Text("Tau’s models appear when you are online.") }
                }
                ModelRows(project: project, models: app.models.models.filter { $0.recommended == true || $0.id == inUse }, done: done)
                if !app.models.levels(of: inUse).isEmpty {
                    Section {
                        NavigationLink(value: Page.effort) {
                            HStack {
                                Text("Effort")
                                Spacer()
                                if effort == app.models.usualEffort(app.content.pack) { Badge("Recommended") }
                                Text(effort.title).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                if !others.isEmpty {
                    Section { NavigationLink("More models", value: Page.more) }
                }
                DeviceModelGroup(project: project, done: done) { path.append(.device($0)) }
            }
            .choices(project == nil ? "Select model" : "Model in this project")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark", action: done) }
            }
            .navigationDestination(for: Page.self) { page in
                switch page {
                case .effort: EffortChooser(project: project)
                case .more: List { ModelRows(project: project, models: others, done: done) }.choices("More models") // NATIVE
                case .device(let id): DeviceModelsPage(focus: id)
                }
            }
        }
        .task {
            await app.models.refresh()
            await app.deviceModels.refresh()
        }
    }

    private var own: Project? { project.flatMap { app.project($0) } }
    /// Whether what is chosen was chosen here, and not in the settings.
    private var isOwn: Bool { own == nil || own?.model != nil }
    private var usual: String { app.models.choice(app.content.pack, in: nil).map(app.models.name(of:)) ?? "Auto" }
    private var automatic: String {
        "Picks a model for each request" + (app.models.last.map { ". Last: \(app.models.name(of: $0))" } ?? "")
    }
    private var inUse: String { app.models.inUse(app.content.pack, in: own) }
    private var effort: Effort { app.models.effort(in: app.content.pack, for: inUse, of: own) }
    private var others: [AssistantModel] { app.models.models.filter { $0.recommended != true && $0.id != inUse } }
}

/// One section for each maker.
private struct ModelRows: View {
    let project: UUID?
    let models: [AssistantModel]
    let done: () -> Void
    @Environment(AppModel.self) private var app

    private var own: Project? { project.flatMap { app.project($0) } }

    var body: some View {
        let inUse = app.models.inUse(app.content.pack, in: own)
        let isOwn = own == nil || own?.model != nil
        ForEach(makers(first: inUse), id: \.self) { maker in
            Section(maker) {
                ForEach(models.filter { $0.provider.name == maker }) { model in
                    let pause = app.content.pack.pause(of: model.id)
                    ChoiceRow(title: model.name, detail: pause?.reason ?? model.line, isOn: isOwn && model.id == app.models.choice(app.content.pack, in: own), isPaused: pause != nil) {
                        app.choose(model.id, for: project)
                        done()
                    }
                    .listRowInsets(EdgeInsets())
                }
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
    let project: UUID?
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    private var own: Project? { project.flatMap { app.project($0) } }
    private var isAutomatic: Bool { app.models.choice(app.content.pack, in: own) == nil }

    var body: some View {
        let pack = app.content.pack
        let model = app.models.inUse(pack, in: own)
        List { // NATIVE
            Section {
                ForEach(app.models.levels(of: model)) { level in
                    Button {
                        app.choose(level, for: project)
                        dismiss()
                    } label: {
                        HStack {
                            Text(level.title)
                            if level == app.models.usualEffort(pack) { Badge("Recommended") }
                            if level == .max { Badge("Uses much more", isWarning: true) }
                            Spacer()
                            if level == app.models.effort(in: pack, for: model, of: own) { Image(systemName: "checkmark").font(.footnote.weight(.semibold)) }
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(level == app.models.effort(in: pack, for: model, of: own) ? .isSelected : [])
                }
            } footer: {
                Text("Higher effort means more thorough answers, but takes longer and uses your limits faster." + (isAutomatic ? " Until you pick another level, Auto asks for less when the work is quick." : ""))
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
        .font(.caption.weight(.medium))
        .foregroundStyle(isWarning ? .primary : .secondary)
        .padding(.horizontal, 10).padding(.vertical, 4)
        .background(isWarning ? Theme.warning.opacity(0.25) : Theme.fill, in: .capsule)
    }
}

private extension View {
    /// A page of choices in a sheet.
    func choices(_ title: String) -> some View {
        scrollContentBackground(.hidden)
            .background(Theme.canvas)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
    }
}

/// What can go with a request, on an iPad. A phone has it in a menu.
struct ContextSheet: View {
    let canAdd: Bool
    let pick: (AgentBar.Source) -> Void
    let done: () -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        NavigationStack {
            List { // NATIVE
                Section {
                    // In the room the camera is already at work, and what it sees is the picture.
                    if app.roomPicture != nil {
                        row("What you see now", "camera.viewfinder", .room)
                    } else if CameraPicker.isAvailable, !app.isInRoom {
                        row("Camera", "camera", .camera)
                    }
                    row("Photos", "photo", .photos)
                    row("Add files", "doc.badge.plus", .files)
                }
                .disabled(!canAdd)
                Section {
                    NavigationLink {
                        List { KernelRows(done: done) }.choices("Kernel for new models")
                    } label: {
                        LabeledContent { Text(app.kernel.title) } label: { Label("Kernel", systemImage: app.kernel.symbol) }
                    }
                    NavigationLink {
                        TeamPage(choice: Binding(get: { app.team }, set: { app.team = $0 }), done: done)
                    } label: {
                        LabeledContent { Text(app.team.title) } label: { Label { Text("Team") } icon: { Image(app.team.picture) } }
                    }
                }
            }
            .choices("Add context")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark", action: done) }
            }
        }
    }

    private func row(_ title: String, _ symbol: String, _ source: AgentBar.Source) -> some View {
        Button { pick(source) } label: {
            Label(title, systemImage: symbol).frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
        }
        .buttonStyle(.plain)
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
                Text("This project keeps the kernel it is made with\(document.project.kernel.map { ", \($0.title)" } ?? "").")
                    .font(.footnote).foregroundStyle(.secondary)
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
            ChoiceHeader(app.document == nil ? "Team for new requests" : "Team in this project")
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
            Section { TeamRows(choice: $choice, done: done) } footer: { TeamNote() }
        }
        .choices("Team")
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
        Text(app.models.isPrivate(app.content.pack, in: app.document?.project) ? "A model on this \(ThisDevice.name) always works alone." : "More help costs more for each request.")
            .font(.footnote).foregroundStyle(.secondary)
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
        .frame(width: 304, height: min(height, 420))
        .presentationCompactAdaptation(.popover) // NATIVE: a popover on a phone too
        .presentationBackground(Theme.card)
    }
}

private struct ChoiceHeader: View {
    let title: String
    init(_ title: String) { self.title = title }

    var body: some View {
        Text(title)
            .font(.footnote).foregroundStyle(.secondary)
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
                    Text(title).foregroundStyle(isPaused ? .secondary : .primary)
                    // A reason is never cut short.
                    if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary).lineLimit(isPaused ? nil : 3) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if isOn { Image(systemName: "checkmark").font(.footnote.weight(.semibold)) }
                if leads { Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary) }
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
