import PhotosUI
import RevZeroCore
import SwiftUI

/// The settings of one project, open or not: what it is, what the assistant should know, and what it has used.
struct ProjectSettings: View {
    enum Tab: String, CaseIterable, Identifiable {
        case general, setup, usage
        var id: String { rawValue }
        var title: String { rawValue.capitalized }
    }

    let id: UUID
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    #if DEBUG
    @State private var tab = Demo.view.flatMap { Tab(rawValue: String($0.dropFirst("project-".count).prefix { $0 != "-" })) } ?? .general
    #else
    @State private var tab = Tab.general
    #endif
    @State private var reader = UsageReader()

    private struct Reading: Hashable {
        var isWanted: Bool
        var isSignedIn: Bool
    }

    var body: some View {
        NavigationStack {
            if let project = app.project(id) {
                Form { // NATIVE
                    Section {
                        VStack(spacing: Theme.gap) {
                            ProjectPicture(project: project)
                            Text(project.name).styled(.title).multilineTextAlignment(.center)
                            Picker("Part", selection: $tab) { ForEach(Tab.allCases) { Text($0.title).tag($0) } }
                                .pickerStyle(.segmented) // NATIVE
                                .labelsHidden()
                                .padding(.top, 8)
                        }
                        .frame(maxWidth: .infinity)
                        // The row is cut to the round corners of a card, even with no card to see. The tabs stay above them.
                        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: Theme.gap, trailing: 0))
                        .listRowBackground(Color.clear)
                    }
                    switch tab {
                    case .general: ProjectGeneral(project: project, close: { dismiss() })
                    case .setup: ProjectSetup(project: project)
                    case .usage: UsageSections(project: id, reader: reader)
                    }
                }
                .scrollDismissesKeyboard(.interactively)
                #if DEBUG
                .modifier(EndOfUsage(sessions: reader.sessions))
                #endif
                .page("Project settings")
                .closes { dismiss() }
            }
        }
        // For the pages that open from it, too.
        .environment(\.isCard, ThisDevice.isMac)
        .task(id: Reading(isWanted: tab == .usage, isSignedIn: app.account.isSignedIn)) {
            if tab == .usage { await reader.read(of: id, in: app) }
        }
        .problemAlert()
    }
}

#if DEBUG
/// Shows the end of the usage page for its photograph. A form does not stay at its end while rows arrive.
private struct EndOfUsage: ViewModifier {
    let sessions: UseBySession?

    func body(content: Content) -> some View {
        ScrollViewReader { page in
            content.task(id: sessions) {
                guard Demo.view == "threads-usage-list", let last = sessions?.rows.last else { return }
                // The rows are there only after they are laid out.
                try? await Task.sleep(for: .milliseconds(500))
                page.scrollTo(last.who, anchor: .top)
            }
        }
    }
}
#endif

private struct ProjectPicture: View {
    let project: Project
    @Environment(AppModel.self) private var app
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFit().padding(8)
            } else {
                Image(systemName: "cube").placeholder(in: 96)
            }
        }
        .frame(width: 96, height: 96)
        .background(Theme.fill, in: .circle)
        .clipShape(.circle)
        .accessibilityHidden(true)
        .task(id: app.photos[project.id, default: 0]) {
            // The file is written when a project closes, so the open one is drawn as it is now.
            if app.document?.id == project.id, app.document?.isMain == true, let scene = app.document?.scene, let now = await app.renderer?.still(of: scene, size: 288) {
                image = now
                return
            }
            guard let still = app.still(of: .project(project.id)) else { return }
            image = await UIImage(contentsOfFile: still.file.path(percentEncoded: false))?
                .byPreparingThumbnail(ofSize: CGSize(width: 288, height: 288))
        }
    }
}

private struct ProjectGeneral: View {
    let project: Project
    let close: () -> Void
    @Environment(AppModel.self) private var app
    @State private var name = ""
    @State private var isDeleting = false
    @FocusState private var isNaming: Bool

    /// The kernel that a model of exact shapes names in its first line.
    private var maker: Maker? {
        guard project.isExact else { return nil }
        let text = app.session(of: project.id)?.document?.source ?? (try? String(contentsOf: app.store.folder(project.id).appending(path: project.start), encoding: .utf8))
        return text.flatMap { makerOf(text: $0) }
    }

    var body: some View {
        Section("Name") {
            TextField("Name", text: $name)
                .focused($isNaming)
                .submitLabel(.done)
                .onSubmit(rename)
                .onChange(of: project.name, initial: true) { name = project.name }
                .onChange(of: isNaming) { if !isNaming { rename() } }
                .onDisappear(perform: rename)
        }
        if let source = project.source { GitHubSection(project: project, source: source) }
        if project.source == nil, project.cloudAccount != nil { LinkSection(project: project) }
        Section {
            Toggle("Pinned", isOn: Binding(get: { project.isPinned }, set: { pin in Task { await app.pin(project, pin) } }))
                .tint(Theme.switchOn)
        } footer: {
            Text("Keeps it at the top of your projects.").footnote()
        }
        Section {
            LabeledContent("Made with", value: project.isAssembly ? "Several models, put together" : maker?.title ?? project.kernel?.title ?? "A finished file")
            LabeledContent("Started") { Text(project.createdAt, format: .dateTime.day().month().year()) }
            LabeledContent("Last changed") { Text(project.updatedAt, format: .relative(presentation: .named)) }
        } footer: {
            if let trouble = app.trouble(in: project.id) { Text(trouble.words).footnote() }
        }
        Section {
            NavigationLink("Reports") { ReportsPage(project: project.id) }
        } footer: {
            Text("Findings that the assistant wrote down here, with pictures, a PDF and files for a shop.").footnote()
        }
        if app.flags.contains(.debugging) {
            Section {
                NavigationLink("Debug zip") { DebugZipPage(project: project.id) }
            } footer: {
                Text("A copy of the project to look into a fault with. The next page says what is in it.").footnote()
            }
        }
        Section {
            Button("Delete project", role: .destructive) { isDeleting = true }
                .confirmationDialog("Delete “\(project.name)”?", isPresented: $isDeleting, titleVisibility: .visible) {
                    Button("Delete project", role: .destructive) {
                        close()
                        Task { await app.delete(project) }
                    }
                } message: {
                    Text(app.loss(of: [project]))
                }
        }
    }

    private func rename() {
        let wanted = name.trimmingCharacters(in: .whitespacesAndNewlines)
        // An empty name is not kept. The last one comes back.
        guard !wanted.isEmpty else { return name = project.name }
        guard wanted != project.name else { return }
        Task { await app.note(project.id) { $0.name = wanted } }
    }
}

/// A link to a project that Tau Cloud keeps, as it is when the page is opened.
private struct LinkSection: View {
    let project: Project
    @Environment(AppModel.self) private var app
    @State private var link: URL?
    @State private var isLooking = true

    var body: some View {
        Section {
            if let link {
                ShareLink("Share a link", item: link) // NATIVE
            } else {
                LabeledContent("Share a link") {
                    if isLooking { Wheel().accessibilityLabel("Making a link") } else { Text("Not yet") }
                }
            }
        } footer: {
            Text(link == nil && !isLooking ? "There is a link once your latest changes are uploaded." : "A link opens the project as it is now, as a copy. It works for you on every device, and for people the project is shared with in Tau.").footnote()
        }
        .task(id: project.updatedAt) {
            isLooking = true
            let found = await app.link(to: project)
            guard !Task.isCancelled else { return }
            (link, isLooking) = (found, false)
        }
    }
}

/// The repository the project came from, and the way back to it.
private struct GitHubSection: View {
    let project: Project
    let source: GitHubSource
    @Environment(AppModel.self) private var app

    var body: some View {
        let projects = app.gitHubProjects
        Section {
            LabeledContent("Repository", value: "\(source.owner)/\(source.name)")
            if source.canChange {
                Picker("Send to", selection: Binding(get: { source.sendsToMain == true }, set: { isMain in Task { await app.note(project.id) { $0.source?.sendsToMain = isMain ? true : nil } } })) {
                    Text("Own branch").tag(false)
                    Text(source.main.name).tag(true)
                }
                .disabled(projects.sending != nil)
                Button { Task { await projects.send(project.id, in: app) } } label: {
                    HStack {
                        Text("Send changes")
                        Spacer()
                        if projects.sending == project.id { Wheel().accessibilityLabel("Sending") }
                    }
                    .contentShape(.rect)
                }
                .disabled(projects.sending != nil)
            }
            if let outcome = projects.outcomes[project.id] {
                Text(outcome).styled(.words, .back)
                if app.gitHubKeys.asks(for: source.connection) {
                    Text("GitHub can mark your changes as Verified.").styled(.words, .back)
                    MarkButton(connection: GitHub.Connection(id: source.connection, login: source.login, subject: source.subject), mark: .permission)
                }
            }
            if let page = source.page { Link("See it on GitHub", destination: page) }
            if let link = source.link { ShareLink("Share a link", item: link) } // NATIVE
        } header: {
            Text("GitHub")
        } footer: {
            Text("\(hint) \(linkHint)").footnote()
        }
    }

    private var linkHint: String {
        source.link == nil
            ? "There is no link to share, because the folder holds several models and a link cannot say which one."
            : "A link opens the project as you last opened or sent it, for people who can see the repository."
    }

    private var hint: String {
        guard source.canChange else { return "GitHub does not let you change this repository. What you change stays on this device." }
        guard source.sendsToMain != true else { return "Your changes go straight into \(source.main.name), for everybody who uses the repository." }
        return "Your changes go to \(source.own.map { "the branch \($0.name)" } ?? "a branch of their own"). The branch \(source.main.name) stays as it is until you take them in on GitHub."
    }
}

/// How work goes here: what the assistant gets with every request, and whether anything may start at all.
private struct ProjectSetup: View {
    let project: Project
    @Environment(AppModel.self) private var app
    @State private var photos: [PhotosPickerItem] = []
    @State private var picksPhotos = false
    @State private var picksFiles = false
    @State private var isAdding = false
    @State private var picksModel = false
    @State private var problem: String?

    var body: some View {
        let context = project.context ?? []
        Section {
            InstructionsField(hint: "How you’d like the assistant to work in this project", words: project.instructions ?? "") { words in
                Task { await app.note(project.id) { $0.instructions = words.isEmpty ? nil : words } }
            }
        } header: {
            Text("Instructions")
        }
        Section {
            Button { picksModel = true } label: {
                LabeledContent("Model") { Text(only.map { "Only \(app.models.title(of: $0))" } ?? (project.model == nil ? "As in the settings (\(model))" : model)) }.contentShape(.rect)
            }
            .buttonStyle(.plain)
            .sheet(isPresented: $picksModel) { ModelChooser(project: project.id, isInSettings: true) { picksModel = false }.environment(app) } // NATIVE
            if only != nil { Button("Any model again") { _ = app.switchModel(nil, .all, in: project.id) } }
        } footer: {
            Text(answers).footnote()
        }
        Section {
            Picker("Design for", selection: Binding(get: { project.design }, set: { app.choose($0, for: project.id) })) {
                Text("As in the settings (\(app.usualDesign.title))").tag(DesignGoal?.none)
                ForEach(DesignGoal.allCases) { Text($0.title).tag(DesignGoal?.some($0)) }
            }
        } footer: {
            Text("\((project.design ?? app.usualDesign).detail). It counts from your next request on.").footnote()
        }
        Section {
            Picker("Team", selection: Binding(get: { project.team }, set: { team in Task { await app.note(project.id) { $0.team = team } } })) {
                Text("As in the settings (\(app.usualTeam.title))").tag(TeamChoice?.none)
                ForEach(TeamChoice.allCases) { Text($0.title).tag(TeamChoice?.some($0)) }
            }
        } footer: {
            Text("\((project.team ?? app.usualTeam).detail).").footnote()
        }
        Section {
            Picker("Variants", selection: Binding(get: { project.variants }, set: { on in Task { await app.note(project.id) { $0.variants = on } } })) {
                Text("As in the settings (\(app.usualVariants ? "On" : "Off"))").tag(Bool?.none)
                Text("On").tag(Bool?.some(true))
                Text("Off").tag(Bool?.some(false))
            }
        } footer: {
            Text(variantsDetail(project.variants ?? app.usualVariants)).footnote()
        }
        Section {
            ForEach(context) { item in
                HStack(spacing: Theme.gap) {
                    Image(systemName: item.symbol).frame(width: 28)
                    Text(item.name).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                    Button { Task { await app.remove(item, from: project.id) } } label: {
                        Image(systemName: "xmark").symbol(in: Theme.target, .back).frame(width: Theme.target, height: Theme.target).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Remove \(item.name)")
                }
                .listRowInsets(EdgeInsets(top: 0, leading: Theme.pad, bottom: 0, trailing: 4))
            }
            MenuButton {
                Button("Photos", systemImage: "photo") { picksPhotos = true }
                Button("Files", systemImage: "doc") { picksFiles = true }
            } label: {
                HStack {
                    Label("Add context", systemImage: "plus")
                    Spacer()
                    if isAdding { Wheel().accessibilityLabel("Adding") }
                }
                .contentShape(.rect)
            }
            .foregroundStyle(.primary)
            .disabled(isAdding || context.count >= ContextItem.limit)
            .photosPicker(isPresented: $picksPhotos, selection: $photos, maxSelectionCount: max(1, ContextItem.limit - context.count), matching: .images)
            .fileImporter(isPresented: $picksFiles, allowedContentTypes: ContextItem.kinds, allowsMultipleSelection: true) { add($0) }
            .onChange(of: photos) { addPhotos() }
            if let problem { Text(problem).styled(.detail) }
        } header: {
            Text("Context")
        } footer: {
            Text("Pictures, notes or data sheets. The assistant gets all of them with every request here, so long ones use more credits. Models on this device read the words when there is room, and see no pictures.").footnote()
        }
        // Rarely wanted, so it comes last. A project on hold has “Go on” where the composer was too.
        Section {
            Button(project.isPaused ? "Go on" : "Put project on hold") {
                Task { if project.isPaused { await app.resume(project.id) } else { await app.pause(project.id) } }
            }
        } footer: {
            Text(project.isPaused ? "What was under way goes on." : "All work in this project stands still, and nothing starts here until you tap Go on.").footnote()
        }
    }

    /// What the choice above is for.
    private var answers: String {
        let team = project.team ?? app.usualTeam
        let word = TeamWords(for: team).one
        if only != nil { return "You asked for this model alone. Choosing another here lifts that, and every \(word) goes back to its own choice." }
        guard team.topology?.isLed == true else { return "Answers here, and in every \(word) started here." }
        return "The usual model and effort of every \(word) here. The assistant can take others for one of them. It leads with this model too, always at low effort."
    }

    /// The one model that everything here has to take, if the person said so.
    private var only: String? { project.onlyModel.flatMap { $0.isEmpty ? nil : $0 } }

    private var model: String { app.models.choice(app.content.pack, in: project).map(app.models.name(of:)) ?? "Auto" }

    private func add(_ picked: Result<[URL], any Error>) {
        switch picked {
        case .success(let files):
            work { for file in files { try await keep(ContextItem.read(file)) } }
        case .failure(let error): problem = message(for: error)
        }
    }

    private func addPhotos() {
        let picked = photos
        guard !picked.isEmpty else { return }
        photos = []
        work {
            for photo in picked {
                let name = "Photo \((app.project(project.id)?.context ?? []).filter(\.isPicture).count + 1)"
                guard let data = try await photo.loadTransferable(type: Data.self) else { throw ContextError.noPicture(name) }
                try await keep(ContextItem.picture(data, name: name))
            }
        }
    }

    private func keep(_ new: (item: ContextItem, data: Data)) async throws { try await app.add(new.item, new.data, to: project.id) }

    /// One batch at a time. What was added before a fault stays.
    private func work(_ body: @escaping @MainActor () async throws -> Void) {
        isAdding = true
        problem = nil
        Task {
            do { try await body() } catch { problem = message(for: error) }
            isAdding = false
        }
    }
}
