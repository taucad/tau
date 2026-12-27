import Metal
import Observation
import os
import RevZeroCore
import SwiftUI

/// Views the assistant can take the person to.
enum Destination: String, CaseIterable {
    case model, parameters, parts, conversation, room, projects, settings
    case projectSettings = "project_settings"
}

/// What can be open about a model. The conversation lies over it. The others cover its lower half, or stand beside it on
/// a wide screen.
enum Panel: String, CaseIterable, Identifiable {
    case parameters, parts, conversation
    var id: String { rawValue }
    var title: String { rawValue.capitalized }
    var symbol: String {
        switch self {
        case .parameters: "slider.horizontal.3"
        case .parts: "square.stack.3d.up"
        case .conversation: "text.bubble"
        }
    }
}

enum Appearance: String, CaseIterable, Identifiable {
    case system, light, dark
    var id: String { rawValue }
    var title: String { rawValue.capitalized }
    var scheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}

/// The app's one root of state: which project is open, what is on screen, and who can change it.
@Observable
final class AppModel {
    private(set) var projects: [Project] = []
    /// How often each project's pictures were written since the app started, so that its row reads them again.
    private(set) var pictures: [UUID: Int] = [:]
    private(set) var isLoaded = false
    private(set) var document: ModelDocument?
    /// The project on its way to the screen. Its row is marked at once, and nothing else is shown in between.
    private(set) var opening: UUID?
    var panel: Panel?
    /// The project's sessions are on screen: beside the model, or in a drawer where there is no room for that.
    var showsSessions = false
    /// The session that is open, after those it was started by.
    var path: [TeamMember] = []
    var session: TeamMember? { path.last }
    var isAtSessions: Bool { showsSessions || !path.isEmpty }
    /// A part of a session that is looked at for a moment.
    var drawer: SessionDrawer?
    /// The message the conversation goes to next.
    var messageToShow: ChatEntry.ID?
    /// The conversation's own line about what the assistant is doing is on the screen, so the bar need not say it too.
    var isActivityInSight = false
    var isInRoom = false
    /// Takes a picture of the room with the model in it, while the room is open.
    var roomPicture: (() async -> UIImage?)?
    var showsSettings = false
    /// The open page of the settings. Without one a phone shows the list of them.
    var settingsPage: SettingsPage?
    /// The project whose settings are open. It need not be the open project.
    var projectInSettings: Project?
    /// What a long hold has picked up.
    private(set) var peek: Peek?
    @ObservationIgnored let places = ProjectPlaces()
    var showsCredit = false
    var problem: String?
    var appearance = Appearance(rawValue: UserDefaults.standard.string(forKey: "appearance") ?? "") ?? .system {
        didSet { UserDefaults.standard.set(appearance.rawValue, forKey: "appearance") }
    }

    /// On a wide screen the projects stand beside the model, until they are put away.
    var showsProjects = UserDefaults.standard.object(forKey: "projects") as? Bool ?? true {
        didSet { UserDefaults.standard.set(showsProjects, forKey: "projects") }
    }
    /// On a phone the open screen has moved aside to show them.
    var isDrawerOpen = false
    /// Whether the person sees the list now, in either way.
    var isListShown = false
    /// What is on screen while no project is open.
    private enum Page { case projects, examples, new }
    private var page = Page.projects
    /// The bar for a new project takes the keyboard as soon as it is there.
    var wantsRequest = false

    /// How new models are made.
    var kernel = Kernel(rawValue: UserDefaults.standard.string(forKey: "kernel") ?? "") ?? .auto {
        didSet { UserDefaults.standard.set(kernel.rawValue, forKey: "kernel") }
    }
    /// What the person wants the assistant to keep in mind in every project.
    var instructions = UserDefaults.standard.string(forKey: "instructions") ?? "" {
        didSet { UserDefaults.standard.set(instructions, forKey: "instructions") }
    }
    /// How long each of these may be: they go with every request.
    static let longestInstructions = 4_000
    /// The person's own words for every project and for the open one, as any assistant gets them.
    var standingInstructions: String {
        [("in every project", instructions), ("in the open project", document?.project.instructions ?? "")].compactMap { place, words -> String? in
            let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
            return words.isEmpty ? nil : "What the person wants you to keep in mind \(place), in their own words:\n<instructions>\n\(words)\n</instructions>"
        }
        .joined(separator: "\n\n")
    }
    /// The dark lines along the edges of a model, and the squares it stands on.
    var showsLines = UserDefaults.standard.object(forKey: "lines") as? Bool ?? true {
        didSet { UserDefaults.standard.set(showsLines, forKey: "lines") }
    }
    var showsGrid = UserDefaults.standard.object(forKey: "grid") as? Bool ?? true {
        didSet { UserDefaults.standard.set(showsGrid, forKey: "grid") }
    }
    /// The kernel at work, as Tau's records name it. The open model's own comes before the choice for new ones.
    var kernelLabel: String {
        let open = document.flatMap { $0.isEmpty ? nil : $0.project.kernel }
        return (open ?? (kernel == .auto && agent.making == .exact ? .replicad : kernel)) == .replicad ? "replicad" : "openscad"
    }
    /// How the assistant shares out its work where a project does not say otherwise.
    var usualTeam = TeamChoice(rawValue: UserDefaults.standard.string(forKey: "topology") ?? "") ?? .solo {
        didSet { UserDefaults.standard.set(usualTeam.rawValue, forKey: "topology") }
    }
    /// How it does now. A choice made in an open project is that project's own.
    var team: TeamChoice {
        get { document?.project.team ?? usualTeam }
        set { if let document { document.note { $0.team = newValue } } else { usualTeam = newValue } }
    }
    /// The person picks a model for one project, or with no project for all that have none of their own. `nil` is Auto.
    func choose(_ model: String?, for project: UUID?) {
        guard let project else { return models.choose(model) }
        change(project) { $0.model = model ?? ModelCatalog.auto }
        if model.map(ModelCatalog.isOnDevice) != true { language.rest() }
    }
    func choose(_ effort: Effort, for project: UUID?) {
        guard let project else { return models.choose(effort, usual: content.pack) }
        let word = effort == models.usualEffort(content.pack) ? ModelCatalog.usual : effort.rawValue
        change(project) { $0.effort = word }
    }
    /// The project has no choice of its own any more.
    func followSettings(_ project: UUID) { change(project) { ($0.model, $0.effort) = (nil, nil) } }

    /// At once in the open project, because the next request may follow.
    private func change(_ id: UUID, _ change: @escaping (inout Project) -> Void) {
        guard let document, document.id == id else {
            Task { await note(id, change) }
            return
        }
        document.note(change)
        list(document.project)
    }

    /// Whether the next model is a new one, for which a kernel has still to be chosen.
    var awaitsKernel: Bool { kernel == .auto && document?.isEmpty != false }

    /// First, because it reads how much memory there is before anything takes some.
    let language = LanguageHost.shared
    let deviceModels = DeviceModels()
    let content = ContentLibrary()
    let models = ModelCatalog()
    let account = Account()
    let dictation = Dictation()
    let measurements = Measurements()
    @ObservationIgnored private(set) lazy var credit = CreditStore(account: account)
    @ObservationIgnored let store = ProjectStore()
    /// `nil` only where Metal is missing, which no supported device is.
    @ObservationIgnored let renderer = MTLCreateSystemDefaultDevice().flatMap { Renderer(device: $0) }
    @ObservationIgnored private(set) lazy var agent = AgentSession(app: self)
    @ObservationIgnored private(set) lazy var providers = Providers(
        hosted: HostedProvider(account: account), apple: AppleProvider(), downloaded: DownloadedProvider(library: deviceModels, host: language)
    )
    @ObservationIgnored private(set) lazy var conversation = Conversation(app: self)
    /// Draws the turning picture of a project that was closed too soon for it.
    @ObservationIgnored private var picturing: Task<Void, Never>?
    /// Draws those of older projects, while none is open.
    @ObservationIgnored private var filling: Task<Void, Never>?
    @ObservationIgnored private var fillingEngine: EngineHost?

    init() { models.join(providers, content) }

    // MARK: - Life cycle

    func start() async {
        language.app = self
        await measurements.start()
        await reload()
        credit.start()
        #if DEBUG
        await Demo.run(in: self)
        #endif
        await content.refresh()
        await models.refresh()
        fillIn()
        await deviceModels.refresh()
    }

    func enterBackground() async {
        // Before anything else: iOS ends an app that uses the graphics processor from the background.
        language.enterBackground()
        conversation.leave()
        // A few seconds are enough to write the project and its geometry.
        let task = UIApplication.shared.beginBackgroundTask()
        await measurements.pause()
        await keep()
        await language.settled()
        UIApplication.shared.endBackgroundTask(task)
    }

    func releaseMemory() {
        measurements.warnedOfMemory()
        language.warn()
        guard let engine = document?.engine else { return }
        Task { await engine.releaseMemory() }
    }

    // MARK: - Projects

    func reload() async {
        projects = await store.all()
        isLoaded = true
    }

    func create(named name: String) async throws {
        try await open(Project(name: name), files: [])
    }

    func open(_ project: Project) async throws {
        try await open(project, files: store.files(of: project))
    }

    /// A long hold on a project or an example shows it larger, starting from its picture. A tap takes the picture on to
    /// the viewer.
    func pickUp(_ piece: Piece.ID, from place: ProjectPlace, opens: Bool = false) {
        guard peek == nil, opening == nil, let spot = places.spot(of: piece, in: place) else { return }
        _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        let project: UUID? = if case .project(let id) = piece { id } else { nil }
        withAnimation(UIAccessibility.isReduceMotionEnabled ? Theme.quick : nil) {
            peek = Peek(piece: piece, project: project, place: place, spot: spot, opens: opens, window: place == .page ? places.page : nil)
        }
    }

    /// It is back in its place, or the viewer has it.
    func putDown(_ peek: Peek) { if self.peek?.id == peek.id { self.peek = nil } }

    /// A tap on a project or an example. The finger that lets go of one it has picked up does not mean one.
    func choose(_ piece: Piece, from place: ProjectPlace? = nil) {
        guard peek == nil else { return }
        // Without a picture there is nothing to take there, and with Reduce Motion nothing travels.
        if let place, places.spot(of: piece.id, in: place)?.image != nil, !UIAccessibility.isReduceMotionEnabled {
            pickUp(piece.id, from: place, opens: true)
            if peek != nil { return }
        }
        Task { await visit(piece) }
    }

    /// A project as it is now, or an example.
    func piece(_ id: Piece.ID) -> Piece? {
        switch id {
        case .project(let id): project(id).map(Piece.project)
        case .example(let id): Example.with(id: id).map(Piece.example)
        }
    }

    /// Open a project, or a copy of an example. Returns whether it is open now.
    @discardableResult func visit(_ piece: Piece) async -> Bool {
        switch piece {
        case .project(let project):
            await visit(project)
            return document?.id == project.id
        case .example(let example):
            // One tap makes one copy.
            guard opening == nil else { return false }
            do { try await open(example) } catch {
                problem = message(for: error)
                return false
            }
            return true
        }
    }

    /// The person picked a project from the list.
    func visit(_ project: Project) async {
        isDrawerOpen = false
        guard opening == nil, document?.id != project.id else { return }
        opening = project.id
        defer { opening = nil }
        await settle()
        do { try await open(project) } catch { problem = message(for: error) }
    }

    /// Leave the open project for the start of a new one.
    func startNew() async {
        isDrawerOpen = false
        await settle()
        await turn(to: .new)
        wantsRequest = true
    }

    /// The page of all projects is on screen. Without any, the start of the first one is there instead.
    var isAtProjects: Bool { document == nil && opening == nil && page == .projects && !projects.isEmpty }
    /// The page of finished models is on screen.
    var isAtExamples: Bool { document == nil && opening == nil && page == .examples }

    /// Leave the open project for the page of all of them.
    func showProjects() async {
        isDrawerOpen = false
        // Nothing to leave: what the assistant was asked there goes on.
        if document != nil { await settle() }
        await turn(to: .projects)
    }

    /// Leave the open project for the page of examples. A request that asked for them ends by itself, and would wait
    /// for its own end here.
    func showExamples(isAsked: Bool = false) async {
        isDrawerOpen = false
        if document != nil, !isAsked { await settle() }
        await turn(to: .examples)
    }

    /// The page first, so that no other is seen in between.
    private func turn(to page: Page) async {
        self.page = page
        await close()
    }

    /// The assistant works on the project it was asked in, never on the one that comes after it.
    private func settle() async {
        // A long build would keep it waiting.
        if agent.isWorking { document?.stop() }
        agent.beginToLeave()
        await conversation.end()
        await agent.leave()
    }

    /// Open a copy of an example, so that anything can be changed in it.
    func open(_ example: Example) async throws {
        guard let folder = example.folder else { throw AppError.noExample }
        let project = Project(name: example.name, entry: example.entry)
        opening = project.id
        defer { opening = nil }
        await settle()
        if peek?.piece == .example(example.id) { peek?.project = project.id }
        try await store.add(project, from: folder)
        try await open(project)
    }

    private func open(_ project: Project, files: [ProjectFile]) async throws {
        guard let renderer else { throw AppError.noGraphics }
        isDrawerOpen = false
        opening = project.id
        defer { opening = nil }
        stopFilling()
        await putAway()
        let document = ModelDocument(project: project, files: files, store: store, device: renderer.device, measurements: measurements)
        await document.saveNow()
        document.onRest = { [weak self] document in
            guard let scene = document.scene, await self?.picture(scene, of: document.id) == true else { return }
            document.isPictured = true
        }
        self.document = document
        page = .projects
        document.open()
        await agent.meet(document)
        await reload()
    }

    /// Leave the open project and give back all of its memory.
    func close() async {
        guard document != nil else { return }
        await putAway()
        await reload()
        fillIn()
    }

    private func putAway() async {
        guard let document else { return }
        panel = nil
        closeSessions()
        isInRoom = false
        document.stop()
        await keep()
        let (id, scene) = (document.id, document.isPictured ? nil : document.scene)
        self.document = nil
        guard let scene else { return }
        let before = picturing
        picturing = Task { [weak self] in
            await before?.value
            _ = await self?.picture(scene, of: id)
        }
    }

    private func keep() async {
        guard let document else { return }
        let picture = document.scene.flatMap { renderer?.thumbnail(of: $0, size: 512) }
        await document.close(thumbnail: picture)
        if picture != nil { pictures[document.id, default: 0] += 1 }
    }

    func rename(_ document: ModelDocument, to name: String) {
        document.rename(name)
        list(document.project)
    }

    func pin(_ project: Project, _ isPinned: Bool) async {
        await note(project.id) { $0.pinned = isPinned ? true : nil }
    }

    /// Change what is written down about a project, open or not.
    func note(_ id: UUID, _ change: (inout Project) -> Void) async {
        if let document, document.id == id {
            document.note(change)
            return list(document.project)
        }
        guard var project = projects.first(where: { $0.id == id }) else { return }
        change(&project)
        // First, so that the next change starts from this one.
        list(project)
        do { try await store.save(project, writing: [:], removing: []) } catch { problem = message(for: error) }
    }

    /// Give the assistant something to have with every request about a project.
    func add(_ item: ContextItem, _ data: Data, to id: UUID) async throws {
        guard let project = project(id) else { return }
        guard (project.context ?? []).count < ContextItem.limit else { throw ContextError.full }
        try await store.add(item, data, to: id)
        await note(id) { $0.context = ($0.context ?? []) + [item] }
    }

    func remove(_ item: ContextItem, from id: UUID) async {
        await note(id) { project in
            let rest = (project.context ?? []).filter { $0.id != item.id }
            project.context = rest.isEmpty ? nil : rest
        }
        await store.remove(item, from: id)
    }

    /// A project as it is now.
    func project(_ id: UUID) -> Project? { document?.id == id ? document?.project : projects.first { $0.id == id } }

    /// Show what was changed without reading every project again.
    private func list(_ project: Project) {
        guard let index = projects.firstIndex(where: { $0.id == project.id }) else { return }
        projects[index].name = project.name
        projects[index].pinned = project.pinned
        projects[index].instructions = project.instructions
        projects[index].context = project.context
        projects[index].team = project.team
        projects[index].model = project.model
        projects[index].effort = project.effort
    }

    func delete(_ project: Project) async {
        if document?.id == project.id {
            await settle()
            document?.stop()
            document = nil
        }
        if peek?.piece == .project(project.id) { peek = nil }
        do { try await store.delete(project.id) } catch { problem = message(for: error) }
        await reload()
    }

    // MARK: - Turning pictures

    /// Draw a model from every side for the project list. Returns false when that was not possible now.
    private func picture(_ scene: ModelScene, of id: UUID) async -> Bool {
        // The system takes the GPU away from an app that has left the screen.
        guard let renderer, UIApplication.shared.applicationState != .background, let pictures = await renderer.turntable(of: scene)
        else { return false }
        do { try await store.saveTurntable(pictures, of: id) } catch { return false }
        self.pictures[id, default: 0] += 1
        return true
    }

    /// Wait for the picture of the project that was closed last.
    func pictured() async { await picturing?.value }

    private static let triedKey = "picturesTried"

    /// Projects from before there were turning pictures get theirs, one at a time, while none is open.
    private func fillIn() {
        guard filling == nil, document == nil, opening == nil, let renderer else { return }
        filling = Task { [weak self] in
            await self?.picturing?.value
            await self?.fill(on: renderer.device)
        }
    }

    private func fill(on device: any MTLDevice) async {
        for project in projects where !store.isPictured(project) {
            // Noted before it is built, so a model that is too much for the phone cannot close the app at every start.
            let tried = UserDefaults.standard.stringArray(forKey: Self.triedKey) ?? []
            guard !Task.isCancelled else { return }
            guard !tried.contains(project.id.uuidString), let files = try? await store.files(of: project),
                  let text = files.first(where: { $0.path == project.start })?.bytes.flatMap({ String(data: $0, encoding: .utf8) }),
                  !text.allSatisfy(\.isWhitespace), !Task.isCancelled
            else { continue }
            UserDefaults.standard.set(tried + [project.id.uuidString], forKey: Self.triedKey)
            let engine = EngineHost(device: device, project: project, files: files)
            fillingEngine = engine
            let scene = try? await engine.build(source: text, overrides: project.overrideList)
            var isDone = scene == nil
            if let scene, !Task.isCancelled { isDone = await picture(scene, of: project.id) }
            guard !Task.isCancelled else {
                // Interrupted, not too much.
                if !isDone || scene == nil { UserDefaults.standard.set(tried, forKey: Self.triedKey) }
                return
            }
            fillingEngine = nil
        }
        filling = nil
    }

    private func stopFilling() {
        filling?.cancel()
        filling = nil
        fillingEngine?.stop()
        fillingEngine = nil
    }

    // MARK: - Getting around

    /// Returns false when the view needs an open project and there is none, or a room and this is a Mac.
    func go(to destination: Destination) async -> Bool {
        showsSettings = false
        projectInSettings = nil
        if destination != .conversation { closeSessions() }
        if destination == .settings || destination == .projectSettings {
            // Without its panel: one sheet at a time.
            if panel != .conversation { panel = nil }
            if destination == .settings { showsSettings = true } else { projectInSettings = document?.project }
            return destination == .settings || document != nil
        }
        if destination == .projects {
            // The page of them, or the list where a project is open: leaving it would stop the assistant that was asked.
            guard document != nil else {
                await showProjects()
                return true
            }
            isInRoom = false
            if panel != .conversation { panel = nil }
            showsProjects = true
            isDrawerOpen = true
            return true
        }
        if destination == .room, !RoomCamera.isSupported { return false }
        isDrawerOpen = false
        guard document != nil else { return false }
        // A panel opens over the room as well as over the model.
        if destination == .room || destination == .model { isInRoom = destination == .room }
        switch destination {
        case .parameters: panel = .parameters
        case .parts: panel = .parts
        case .conversation: panel = .conversation
        case .model, .room, .projects, .settings, .projectSettings: panel = nil
        }
        return true
    }

    /// The button of a panel opens it, and closes it again. A session has the place of the others, and makes room for them.
    func toggle(_ panel: Panel) {
        let wasCovered = isAtSessions && panel != .conversation
        if wasCovered { closeSessions() }
        self.panel = self.panel == panel && !wasCovered ? nil : panel
    }

    /// Open a session on top of those it was started by, so that the way back leads up through them.
    func open(_ session: TeamMember) {
        path = agent.team?.path(to: session) ?? [session]
        showsSessions = false
        drawer = nil
    }

    func closeSessions() {
        showsSessions = false
        path = []
        drawer = nil
    }

    /// Open the conversation at what the assistant just said. The card over the bar has then done its work, unless it
    /// holds something to act on.
    func showReply() {
        messageToShow = agent.isWorking ? nil : document?.project.chat.last { $0.role != .person }?.id
        panel = .conversation
        if !agent.isWorking, agent.problem == nil { agent.dismiss() }
    }

    /// What the person is looking at, for the assistant.
    func screenDescription(for pick: ModelPick) -> String {
        var lines: [String] = []
        if let document {
            let view = switch panel {
            case .parameters: "the model and its parameters, as sliders and switches"
            case .parts: "the model and the tree of its parts"
            case .conversation: "this conversation, with the model behind it"
            case nil: "the model"
            }
            lines.append("The person has the project “\(document.project.name)” open and sees \(view).")
            if let session { lines.append("The session “\(session.title)” is open beside it.") }
            if isInRoom { lines.append("The model stands in their room, seen through the camera.") }
            if !showsLines { lines.append("They have turned the lines on its edges off.") }
            if !showsGrid { lines.append("They have turned the grid under it off.") }
            lines.append(document.summary(withSource: true))
            if let part = document.part, let title = document.selectedTitle {
                lines.append("They have selected the part “\(title)” (\(part)), and “this” or “it” most likely means it.")
            }
            if let selected = document.selectedText {
                lines.append("They have selected the part made by this statement, and “this” or “it” most likely means it:\n\(selected)")
            }
        } else if isAtProjects {
            lines.append("The person is on the page of all their projects, each with its picture; none is open. To make something new, create a project first.")
        } else if isAtExamples {
            lines.append("The person is on the page of examples: finished models, each with its picture, of which they can open a copy. No project is open. To make something new, create a project first.")
        } else {
            lines.append("The person is at the start of something new; no project is open. To make something new, create a project first.")
        }
        if document == nil || isListShown, !projects.isEmpty {
            let list = projects.prefix(30).map { "\($0.id.uuidString) \($0.name)\($0.isPinned ? " (pinned)" : "")" }
            lines.append("Their projects\(document == nil ? "" : ", in the list on their screen"), newest first:\n" + list.joined(separator: "\n"))
        }
        // A model on the device has steps of its own and no tool for exact shapes.
        if let brief = kernel.brief ?? (ModelCatalog.isOnDevice(pick.model) ? nil : agent.making.brief) { lines.append(brief) }
        lines.append("The assistant's model is \(models.name(of: pick.model))\(models.choice(content.pack, in: document?.project) == nil ? ", which Auto picked for this request" : ""), with \(pick.effort.title.lowercased()) effort.")
        if showsSettings {
            lines.append("The settings are open on top\(settingsPage.map { ", at “\($0.title)”" } ?? ""). They hold: \(SettingsPage.allCases.map(\.title).joined(separator: ", ")).")
        }
        if let projectInSettings { lines.append("The settings of the project “\(projectInSettings.name)” are open on top: its name, your instructions and context for it, and what it has used.") }
        if showsCredit { lines.append("The page where they buy credit is open on top. Only they can buy; you cannot do it for them.") }
        return "<screen>\n\(lines.joined(separator: "\n"))\n</screen>"
    }
}

nonisolated enum AppError: LocalizedError {
    case noGraphics, noExample
    var errorDescription: String? {
        switch self {
        case .noGraphics: "This device cannot draw 3D models."
        case .noExample: "That example is not in this version of the app."
        }
    }
}
