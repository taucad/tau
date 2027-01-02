import Metal
import Observation
import os
import RevZeroCore
import SwiftUI

/// Views the assistant can take the person to.
extension Destination {
    /// By the word an assistant has for it.
    init?(word: String) {
        guard let found = destinations().first(where: { destinationWord(to: $0) == word }) else { return nil }
        self = found
    }
}

extension Panel {
    var title: String {
        switch self {
        case .parameters: "Parameters"
        case .parts: "Parts"
        case .conversation: "Conversation"
        case .history: "History"
        case .bench: "Bench"
        }
    }
    var symbol: String {
        switch self {
        case .parameters: "slider.horizontal.3"
        case .parts: "square.stack.3d.up"
        case .conversation: "text.bubble"
        case .history: "clock.arrow.circlepath"
        case .bench: "cpu"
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
    /// The last change that the app made to each project on the list, while a reading of the disk may be older.
    @ObservationIgnored private var listed: [UUID: ListedChange] = [:]
    /// How much has happened to the list, and the count at which the newest reading that it shows began.
    @ObservationIgnored private var counted: UInt64 = 0
    @ObservationIgnored private var lastRead: UInt64 = 0
    /// Those of `projects` that other devices made and this one has not downloaded.
    private(set) var elsewhere: [UUID: CloudProject] = [:]
    /// The account's projects in Tau Cloud, as it listed them last.
    @ObservationIgnored private var cloud: [CloudProject] = []
    /// Projects that were deleted here and may still be in the cloud, by their names there.
    @ObservationIgnored private var gone = Set(UserDefaults.standard.stringArray(forKey: "deletedProjects") ?? []) {
        didSet { UserDefaults.standard.set(gone.sorted(), forKey: "deletedProjects") }
    }
    /// How often each project's turning pictures were written since the app started, so that its row reads them again.
    private(set) var pictures: [UUID: Int] = [:]
    /// The same for its still picture, which the pages show.
    private(set) var photos: [UUID: Int] = [:]
    private(set) var isLoaded = false
    /// The assistant that works on what is on the screen.
    var agent: AgentSession { front ?? first }
    private var front: AgentSession?
    @ObservationIgnored private lazy var first = AgentSession(app: self)
    /// Those whose work the person has left, the oldest first. Each has its own project, conversation and agents. One that
    /// is done has given its model's memory back, and stays until its answer is seen.
    private(set) var behind: [AgentSession] = []
    /// Projects that are being read from disk.
    @ObservationIgnored private var arriving: Set<UUID> = []
    /// The open project: the one on the screen.
    var document: ModelDocument? { agent.document }
    /// The project on its way to the screen. Its row is marked at once, and nothing else is shown in between.
    private(set) var opening: UUID?
    var panel: Panel?
    /// The button that leads back from parts shown alone, on its way between the bar and the panel.
    let wayBack = WayBack()
    /// The sessions and pages of all sessions that the person opened on the project, in that order. The last one is in front:
    /// beside the model, or as a screen of its own where there is no room for that. Only `follow` changes it.
    private(set) var trail: [SessionPlace] = []
    /// The session in front.
    var session: TeamMember? { trail.last?.session }
    var isAtSessions: Bool { !trail.isEmpty }
    /// The person is asked for its new name.
    var sessionToRename: TeamMember?
    /// The person picks another model for it, or wants it resolved while it is at work.
    var sessionToSwitch: TeamMember?
    var sessionToResolve: TeamMember?
    /// A part of a session that is looked at for a moment.
    var drawer: SessionDrawer?
    /// The message the conversation goes to next.
    var messageToShow: ChatEntry.ID?
    /// The conversation's own line about what the assistant is doing is on the screen, so the bar need not say it too.
    var isActivityInSight: Bool { isLineInSight || agent.pen.isWriting(answerInSight) }
    var isLineInSight = false
    /// The assistant's answer that is on the screen. While it is being written it says so by itself.
    var answerInSight: UUID?
    var isInRoom = false
    /// Its picture is there, and the model stands in it.
    var isRoomOpen = false
    /// Takes a picture of the room with the model in it, while the room is open.
    var roomPicture: (() async -> UIImage?)?
    var showsSettings = false
    /// The ideas stand side by side, over the history.
    var isComparing = false
    /// The open page of the settings. Without one a phone shows the list of them.
    var settingsPage: SettingsPage?
    /// The project whose settings are open. It need not be the open project.
    var projectInSettings: Project?
    /// The reports of a project that are open on top, or one of them.
    var reportsInSight: ReportsInSight?
    /// Goes up when a report was written or removed, so that the pages of them read again.
    private(set) var reportChanges = 0
    /// The artifacts of all projects, as they were read last.
    var shelf = ArtifactShelf()
    /// Where reports are shown to others. A demo has its own.
    @ObservationIgnored lazy var artifactPlace: any ArtifactPlace = TauCloud(account: account)
    /// The tests of the models. Without it a turn ends as soon as the shape is sound.
    @ObservationIgnored var tests: (any TestBench)?
    /// What a long hold has picked up.
    private(set) var peek: Peek?
    @ObservationIgnored let places = ProjectPlaces()
    @ObservationIgnored let stills = Stills()
    @ObservationIgnored let previews = Previews()
    /// Where the pictures of projects are for other devices. A demo has its own.
    @ObservationIgnored lazy var previewPlace: any PreviewPlace = TauCloud(account: account)
    @ObservationIgnored private var previewing: Task<Void, Never>?
    /// Works out what the assistant asks of its models. There is none until it does.
    @ObservationIgnored var analyses: AnalysisAsker?
    /// Which project is on its way from a tap to the screen. The rule is in the core (`visit`).
    private var visiting = visitInitial()
    /// Those tapped since nothing was on its way. The core knows them by their place here.
    private var tapped: [(piece: Piece, place: ProjectPlace?)] = []
    /// The project that comes takes a while, and the one before is out of sight until then.
    private(set) var hidesLeft = false
    /// The list stays open until the project is on the screen.
    @ObservationIgnored private var isVisiting = false
    @ObservationIgnored private let ready = ReadyScenes()
    /// Projects that have left the screen and are being saved for the last time.
    @ObservationIgnored private var farewells: [UUID: Task<Void, Never>] = [:]
    var showsCredit = false
    /// What a menu or a key asked for, until the screen that can do it has taken it.
    var asked: Act?
    /// A file is being made to be shared.
    var isSharing = false
    /// The page of real things to put beside the model.
    var showsThings = false
    /// The catalogue of parts to put beside the model, and the list of what there is to buy and to make for it.
    var showsCatalogue = false
    var showsNeeded = false
    /// How near each kind of check comes to an answer that is known, over the page of examples.
    var showsKnownAnswers = false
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
    private enum Page { case projects, examples, artifacts, new }
    private var page = Page.projects
    /// What the page of projects shows. Not kept for the next start, where projects would seem to be lost.
    var projectKind = ProjectKind.all
    /// The bar for a new project takes the keyboard as soon as it is there.
    var wantsRequest = false
    /// The person's photos lie in a drawer under the bar.
    var photoTray: PhotoTray?
    /// They were asked for where there is no room for them, and the next bar on the screen opens them.
    var wantsPhotos = false

    /// How new models are made.
    var kernel = Kernel(rawValue: UserDefaults.standard.string(forKey: "kernel") ?? "") ?? .auto {
        didSet { UserDefaults.standard.set(kernel.rawValue, forKey: "kernel") }
    }
    /// Which kernel builds a new model of exact shapes. The model keeps it, whatever is chosen here later.
    var exactMaker = Maker(word: UserDefaults.standard.string(forKey: "exact-maker") ?? "") ?? .replicad {
        didSet { UserDefaults.standard.set(exactMaker.word, forKey: "exact-maker") }
    }
    /// What the person wants the assistant to keep in mind in every project.
    var instructions = UserDefaults.standard.string(forKey: "instructions") ?? "" {
        didSet { UserDefaults.standard.set(instructions, forKey: "instructions") }
    }
    /// How long each of these may be: they go with every request.
    static let longestInstructions = 4_000
    /// The person's own words for every project and for one, as any assistant gets them.
    func standingInstructions(in document: ModelDocument?) -> String {
        [("in every project", instructions), ("in the open project", document?.about.instructions ?? "")].compactMap { place, words -> String? in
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
    /// What the person adds to the light on a model in the room, in powers of two. It counts only while Debugging is on.
    var roomBrightness = UserDefaults.standard.double(forKey: "roomBrightness") {
        didSet { UserDefaults.standard.set(roomBrightness, forKey: "roomBrightness") }
    }
    private(set) var flags = FeatureFlag.kept {
        didSet { FeatureFlag.kept = flags }
    }
    func turn(_ flag: FeatureFlag, on isOn: Bool) {
        if isOn { flags.insert(flag) } else { flags.remove(flag) }
        if flag == .syncing { Task { await syncAll() } }
    }
    /// Whether the app speaks of models on this device. A choice made while it did still counts.
    var showsDeviceModels: Bool { flags.contains(.deviceModels) }
    /// Those to choose from, where `chosen` is the choice now.
    func deviceModels(chosen: String?) -> [AssistantModel] {
        models.deviceModels.filter { isListedHere(isShown: showsDeviceModels, isChosen: $0.id == chosen) }
    }
    /// The kernel at work, as Tau's records name it. The open model's own comes before the choice for new ones.
    func kernelLabel(in session: AgentSession) -> String {
        let open = session.document.flatMap { $0.isEmpty ? nil : $0.project.kernel }
        return (open ?? (kernel == .auto && session.making == .exact ? .replicad : kernel)) == .replicad ? "replicad" : "openscad"
    }
    /// Read at the start, before anybody can change a default.
    private let defaultsBefore = ProjectSeed.before
    /// How the assistant shares out its work in new projects.
    var usualTeam = ProjectSeed.now.team {
        didSet { UserDefaults.standard.set(usualTeam.rawValue, forKey: ProjectSeed.teamKey) }
    }
    /// How it does now. A choice made in an open project is that project's own.
    var team: TeamChoice {
        get { team(in: document) }
        set { if let document { document.note { $0.team = newValue } } else { usualTeam = newValue } }
    }
    func team(in document: ModelDocument?) -> TeamChoice { team(of: document?.about) }
    func team(of project: Project?) -> TeamChoice { ProjectSeed.setting(\.team, \.team, of: project, now: usualTeam) }
    /// Whether the assistant may make versions beside the model, for whoever asks for them, in new projects.
    var usualVariants = ProjectSeed.now.variants {
        didSet { UserDefaults.standard.set(usualVariants, forKey: ProjectSeed.variantsKey) }
    }
    func makesVariants(in document: ModelDocument?) -> Bool { makesVariants(in: document?.about) }
    func makesVariants(in project: Project?) -> Bool { ProjectSeed.setting(\.variants, \.variants, of: project, now: usualVariants) }

    /// What models are designed for in new projects.
    var usualDesign = ProjectSeed.now.design {
        didSet { UserDefaults.standard.set(usualDesign.rawValue, forKey: ProjectSeed.designKey) }
    }
    /// What they are designed for now. A choice made in an open project is that project's own.
    var design: DesignGoal {
        get { design(in: document) }
        set { if let id = document?.id { choose(newValue, for: id) } else { usualDesign = newValue } }
    }
    func design(in document: ModelDocument?) -> DesignGoal { design(of: document?.about) }
    func design(of project: Project?) -> DesignGoal { ProjectSeed.setting(\.design, \.design, of: project, now: usualDesign) }
    func choose(_ design: DesignGoal, for project: UUID) { change(project) { $0.design = design } }

    /// The person picks a model by hand, or with no project the one that new projects begin with. `nil` is Auto.
    ///
    /// - Parameters:
    ///   - scope: Given in the project's settings, where the list is always about the project. Elsewhere the core says what a pick
    ///     in the main conversation means: under “only this” it is about the limit.
    ///   - isInConversation: Picked where the person talks with the assistant, so the quiet line stands there.
    func choose(_ model: String?, for project: UUID?, scope: SwitchScope? = nil, isInConversation: Bool = true) {
        guard let project else { return models.choose(model) }
        // One that was deleted meanwhile says nothing about the next ones.
        guard let now = self.project(project) else { return }
        let meant = choiceMeant(project: models.choices(content.pack, in: now), isMain: true, namesOther: false, word: scope, model: model ?? "")
        switchModel(model ?? "", meant, in: project, askedIn: isInConversation ? 0 : nil)
    }

    /// The one place where a choice of a model changes, whoever makes it (`choice_step`). It counts from the next request on, and
    /// one quiet line says so in every conversation whose model is another one now.
    ///
    /// - Parameters:
    ///   - model: Empty for Auto, and `nil` to take a choice back.
    ///   - thread: The one that it is about, where it is about one.
    ///   - asked: The number in the tree of whoever the person talked with, and 0 for the project's own conversation.
    ///   - said: The number of the message in which the person asks, where an agent does this for them.
    @discardableResult
    func switchModel(
        _ model: String?, _ scope: SwitchScope, in id: UUID, of thread: TeamMember? = nil, askedIn asked: UInt32? = nil, by who: Switcher = .person,
        said: UInt64 = 0, isOffered: Bool = true
    ) -> SwitchMeets {
        guard let project = self.project(id) else { return .stays(why: .notAsked) }
        let team = session(of: id)?.team.flatMap { $0.project == id ? $0 : nil }
        let (before, threads) = (models.choices(content.pack, in: project), team?.choosers ?? [])
        func inForce(_ choice: ProjectChoice) -> [String] {
            [choiceNow(project: choice, thread: threadChoiceInitial()).model] + threads.map { choiceNow(project: choice, thread: $0.ownChoice).model }
        }
        let was = inForce(before)
        let step = choiceStep(project: before, thread: thread?.ownChoice ?? threadChoiceInitial(), by: who, scope: scope, model: model, said: said, isOffered: isOffered)
        if let thread { team?.keep(step.thread, of: thread) }
        let now = inForce(step.project)
        let line = saysModel(isOther: now[0] != was[0], isAskedHere: asked == 0, scope: scope, meets: step.meets) ? modelLine(step.project, nil) : nil
        if step.project != before || line != nil {
            change(id) {
                $0.take(step.project, after: before)
                if let line { $0.sayModel(line) }
            }
        }
        for (place, member) in threads.enumerated() where saysModel(isOther: now[place + 1] != was[place + 1], isAskedHere: asked == member.id, scope: scope, meets: step.meets) {
            team?.sayModel(modelLine(step.project, member), in: member)
        }
        if !ModelCatalog.isOnDevice(now[0]) { language.rest() }
        return step.meets
    }

    private func modelLine(_ project: ProjectChoice, _ thread: TeamMember?) -> String {
        models.title(of: choiceNow(project: project, thread: thread?.ownChoice ?? threadChoiceInitial()).model)
    }

    /// An agent passes on that the person asked for another model. `member` is that agent, and `nil` the assistant alone.
    func switchModel(_ input: JSONValue, by member: TeamMember?, for thread: TeamMember?, in session: AgentSession) -> ToolResult {
        guard let id = session.document?.id, let project = session.document?.project else { return .failure("No project is open.") }
        let named = (input["model"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !named.isEmpty else { return .failure("Name a model.") }
        let offered = models.models.filter { models.mayReceive($0.id) && content.pack.pause(of: $0.id) == nil }
        let isNone = named.lowercased() == "none"
        let found = offered.first { $0.name.lowercased() == named.lowercased() || $0.id == named } ?? offered.first { $0.name.localizedCaseInsensitiveContains(named) }
        let model: String? = isNone ? nil : named.lowercased() == "auto" ? "" : found?.id ?? named
        let isMain = member == nil || member?.id == 0
        let word: SwitchScope? = switch input["for"]?.string {
        case "all": .all
        case "coordinator", "project": .project
        case "new": .started
        default: isNone && thread == nil ? .all : nil
        }
        let scope = isMain ? choiceMeant(project: models.choices(content.pack, in: project), isMain: true, namesOther: thread != nil, word: word, model: model) : .one
        let who: Switcher = isMain ? .coordinator : member?.role == .thread ? .thread(isOwn: thread === member) : .worker
        let said = session.said(input["quote"]?.string ?? "", in: input["said"]?.number.flatMap { UInt64(exactly: $0) })
        let meets = switchModel(model, scope, in: id, of: thread, askedIn: member?.id ?? 0, by: who, said: said ?? 0, isOffered: isNone || model == "" || found != nil)
        let words = switchTold(
            meets: meets, scope: scope, title: thread === member ? nil : thread?.title, model: isNone ? nil : model == "" ? models.title(of: "") : found?.name ?? named,
            offered: offered.map(\.name)
        )
        return if case .stays = meets { .failure(words) } else { ToolResult(text: words) }
    }

    func choose(_ effort: Effort, for project: UUID?) {
        guard let project else { return models.choose(effort, usual: content.pack) }
        let word = effort == models.usualEffort(content.pack) ? ModelCatalog.usual : effort.rawValue
        change(project) { $0.effort = word }
    }
    /// Whether the person can choose what new threads, or workers, start with beside the coordinator's model. Under Auto a request may
    /// begin some. A model on this device works alone.
    func hasStartedModel(_ project: Project) -> Bool {
        guard !models.isPrivate(content.pack, in: project) else { return false }
        return (team(of: project).topology.map { [$0] } ?? [.solo, .threaded]).contains { startsWithOwnModel(topology: $0.rules) }
    }

    /// The person's words go to a session.
    func say(_ draft: Draft, to session: TeamMember, of team: Team) {
        let words = draft.words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty || !draft.pictures.isEmpty else { return }
        team.say(words.isEmpty ? "Use this picture." : words, pictures: draft.pictures, to: session.id)
    }

    /// Whether the person has this session before their eyes.
    func isInFront(_ member: TeamMember, of agents: AgentSession) -> Bool { agents === agent && session === member && notices.leftAt == nil }

    /// At once in a project that is open, on the screen or behind it, because the next request may follow.
    func change(_ id: UUID, _ change: @escaping (inout Project) -> Void) {
        guard let document = session(of: id)?.document else {
            Task { await note(id, change) }
            return
        }
        document.note(change)
        list(document.project)
    }

    /// Whether the next model is a new one, for which a kernel has still to be chosen.
    func awaitsKernel(in document: ModelDocument?) -> Bool { kernel == .auto && document?.isEmpty != false }

    /// First, because it reads how much memory there is before anything takes some.
    let language = LanguageHost.shared
    let deviceModels = DeviceModels()
    let content = ContentLibrary()
    let models = ModelCatalog()
    let account = Account()
    let dictation = Dictation()
    let measurements = Measurements()
    let links = Links()
    @ObservationIgnored private(set) lazy var credit = CreditStore(account: account)
    @ObservationIgnored private(set) lazy var signingDevices = SigningDevices(account: account)
    @ObservationIgnored private(set) lazy var gitHub = GitHub(account: account)
    @ObservationIgnored private(set) lazy var gitHubKeys = GitHubKeys(account: account, devices: signingDevices)
    @ObservationIgnored private(set) lazy var gitHubProjects: GitHubProjects = {
        let projects = GitHubProjects(gitHub: gitHub, account: account)
        projects.signer = { [weak self] id in
            guard let self, flags.contains(.signatures), let connection = await gitHub.connection(id) else { return nil }
            return await gitHubKeys.signer(for: connection)
        }
        return projects
    }()
    @ObservationIgnored let store = ProjectStore()
    /// `nil` only where Metal is missing, which no supported device is.
    @ObservationIgnored let renderer = MTLCreateSystemDefaultDevice().flatMap { Renderer(device: $0) }
    /// The model on a page of pictures that turns because it is touched.
    @ObservationIgnored private(set) lazy var spinner = Spinner(renderer: renderer) { [weak self] in await self?.model(of: $0) }
    /// The model that turned last, for the next touch.
    @ObservationIgnored private var touched: (picture: Stills.Want, scene: ModelScene)?
    /// Time in the background, for all of them together.
    @ObservationIgnored let away = AwayWork()
    @ObservationIgnored private(set) lazy var notices = Notices { [weak self] project, session in Task { await self?.open(fromNotice: project, session: session) } }
    @ObservationIgnored private(set) lazy var providers = Providers(
        hosted: HostedProvider(account: account), apple: AppleProvider(), downloaded: DownloadedProvider(library: deviceModels, host: language)
    )
    @ObservationIgnored private(set) lazy var conversation = Conversation(app: self)
    /// Draws the turning picture of a project that was closed too soon for it.
    @ObservationIgnored private var picturing: Task<Void, Never>?
    /// Draws those of older projects, while none is open.
    @ObservationIgnored private var filling: Task<Void, Never>?
    @ObservationIgnored private var fillingEngine: EngineHost?

    init() {
        models.join(providers, content)
        _ = notices
        // What waited for the network goes on.
        deviceModels.onConnected = { [weak self] in
            guard let self else { return }
            for session in [agent] + behind { session.team?.reconnected() }
        }
    }

    // MARK: - Life cycle

    func start() async {
        language.app = self
        await measurements.start()
        ProjectTests.open(in: self)
        await reload()
        await store.dropTiles()
        credit.onEnough = { [weak self] in self?.agent.creditArrived() }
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
        document?.bench.away()
        // Before anything else: iOS ends an app that uses the graphics processor from the background.
        language.enterBackground()
        spinner.stop()
        dictation.stop()
        conversation.leave()
        // A few seconds are enough to write the project and its geometry.
        await Host.finishing {
            await store.tryAgain()
            await measurements.pause()
            if let document { await keep(document) }
            for session in behind { await session.document?.saveNow() }
            await farewelled()
            await language.settled()
        }
    }

    func releaseMemory() {
        measurements.warnedOfMemory()
        language.warn()
        stills.release()
        Formulas.releaseMemory()
        touched = nil
        ready.release()
        document?.check.release()
        analyses?.release()
        Task { await releaseEngines() }
    }

    // MARK: - Projects

    func reload() async {
        let began = count()
        let all = await store.all()
        let names = await store.names().union(all.compactMap(\.cloudProject))
        var others = cloudOwner == nil ? [] : cloud.filter { waitsInCloud(isOpen: $0.isOpen, isHere: names.contains($0.id), isGone: gone.contains($0.id)) }
        // Another reading that began later was here first.
        guard began > lastRead else { return }
        lastRead = began
        let here = newest(all.filter { $0.isTaus != true }, asOf: began)
        // One that was downloaded meanwhile is here already.
        let ids = Set(here.map(\.id))
        others.removeAll { ids.contains($0.here) }
        elsewhere = Dictionary(others.map { ($0.here, $0) }) { first, _ in first }
        let new = others.isEmpty ? here : (here + others.map { Project($0, of: cloudOwner) }).sorted { $0.updatedAt > $1.updatedAt }
        // Nothing on the screen is laid out again for a list that is the same.
        if new != projects { projects = new }
        guard !isLoaded else { return }
        // The first page comes with its pictures, and not one after another.
        let first = projects.filter(\.isPinned) + projects.filter { !$0.isPinned }
        await stills.load(first.prefix(12).compactMap { still(of: .project($0.id)) })
        isLoaded = true
    }

    /// Counts up with everything that happens to the list, so that a change and a reading can be told apart by age.
    private func count() -> UInt64 {
        counted += 1
        return counted
    }

    /// What was read from the disk, but as the list has it where that is newer. `readingIsNewest` in the core decides.
    private func newest(_ all: [Project], asOf began: UInt64) -> [Project] {
        let own = listed.filter { !readingIsNewest(change: $0.value, began: began) }
        listed = own
        guard !own.isEmpty else { return all }
        // One that is not on the list any more was deleted while the disk was read.
        return (all.filter { own[$0.id] == nil } + projects.filter { own[$0.id] != nil }).sorted { $0.updatedAt > $1.updatedAt }
    }

    /// The list has this project before the disk does, until `noteWritten` says otherwise. The result is for that.
    private func noteAhead(_ id: UUID) -> UInt64 {
        let now = count()
        listed[id] = ListedChange(at: now, isWritten: false)
        return now
    }

    /// What the list had at `change` was saved. If that failed the disk has the last word all the same.
    private func noteWritten(_ id: UUID, since change: UInt64) {
        guard let last = listed[id] else { return }
        listed[id] = listedAfterSave(change: last, saved: change, now: count())
    }

    /// Where the picture of a project or an example is, and how often it was written.
    func still(of piece: Piece.ID) -> Stills.Want? {
        switch piece {
        case .project(let id): Stills.Want(piece: piece, file: elsewhere[id] == nil ? store.thumbnail(of: id) : previews.picture(of: id), version: photos[id, default: 0])
        case .example(let id): Example.with(id: id)?.picture.map { Stills.Want(piece: piece, file: $0) }
        }
    }

    /// An empty project, on the screen or for the assistant that asks for one.
    func create(named name: String, in session: AgentSession? = nil) async throws {
        if session == nil { await stepAway() }
        try await open(Project(name: name, with: (session ?? agent).seed), files: [], in: session ?? agent)
    }

    /// A long hold on a project or an example shows it larger, starting from its picture. A tap takes the picture on to
    /// the viewer.
    func pickUp(_ piece: Piece.ID, from place: ProjectPlace, opens: Bool = false) {
        guard peek == nil || opens, opening == nil, let spot = places.spot(of: piece, in: place) else { return }
        Host.endTyping()
        let project: UUID? = if case .project(let id) = piece { id } else { nil }
        // Another picture that is on its way fades, and this one with it.
        withAnimation(Host.isCalm || peek != nil ? Theme.quick : nil) {
            peek = Peek(piece: piece, project: project, place: place, spot: spot, opens: opens, window: place == .page ? places.page : nil)
        }
    }

    /// It is back in its place, or the viewer has it.
    func putDown(_ peek: Peek) { if self.peek?.id == peek.id { self.peek = nil } }

    /// A tap on a project or an example. The last one wins, also while another is on its way. The finger that lets go of
    /// one it has picked up does not mean one.
    func choose(_ piece: Piece, from place: ProjectPlace? = nil) {
        if visiting.stage == .rest {
            guard peek == nil, opening == nil else { return }
            tapped = []
        }
        let seat = tapped.firstIndex { $0.piece.id == piece.id } ?? tapped.count
        if seat == tapped.count { tapped.append((piece, place)) }
        follow(.tapped(piece: UInt32(seat)))
    }

    /// The picture is where the viewer draws the model. Returns whether the project is open now.
    @discardableResult func land() async -> Bool {
        guard case .open(let seat) = follow(.landed) else { return false }
        let isOpen = await visit(tapped[Int(seat)].piece)
        follow(.opened)
        return isOpen
    }

    @discardableResult private func follow(_ event: VisitEvent) -> VisitEffect {
        let step = visitStep(visit: visiting, event: event)
        visiting = step.visit
        switch step.effect {
        case .fly(let seat): fly(tapped[Int(seat)].piece, from: tapped[Int(seat)].place)
        case .none, .open: break
        }
        return step.effect
    }

    private func fly(_ piece: Piece, from place: ProjectPlace?) {
        let isOpen = if case .project(let project) = piece { document?.id == project.id } else { false }
        // Without a picture there is nothing to take there, and with Reduce Motion nothing travels.
        if let place, !isOpen, places.spot(of: piece.id, in: place)?.image != nil, Host.picturesTravel {
            pickUp(piece.id, from: place, opens: true)
            if peek?.piece == piece.id { return }
        }
        if peek != nil { withAnimation(Theme.quick) { peek = nil } }
        Task { await land() }
    }

    /// The project that will be on the screen: the one on its way there, or the open one.
    var goal: UUID? {
        if let seat = visitGoal(visit: visiting), case .project(let project) = tapped[Int(seat)].piece { return project.id }
        return opening ?? document?.id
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

    /// The person picked a project.
    ///
    /// Behind an open list the screen comes back once the new model is on it, so that nothing is made ready while it
    /// slides. One that takes longer than a moment comes back without the old model.
    func visit(_ project: Project) async {
        guard opening == nil, document?.id != project.id else { return isDrawerOpen = false }
        opening = project.id
        (isVisiting, hidesLeft) = (true, false)
        defer { (opening, isVisiting, hidesLeft) = (nil, false, false) }
        let patience = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(0.3)) } catch { return }
            self?.hidesLeft = true
            self?.isDrawerOpen = false
        }
        defer { patience.cancel() }
        do { try await open(project) } catch { problem = message(for: error) }
        while isDrawerOpen, let document, document.id == project.id, !document.isInSight, document.failure == nil, !document.isEmpty {
            do { try await Task.sleep(for: .milliseconds(8)) } catch { break }
        }
        // Another one was tapped meanwhile, and the list stays for it.
        if goal == nil || goal == project.id { isDrawerOpen = false }
    }

    /// Leave the open project for the start of a new one.
    func startNew() async {
        await turn(to: .new)
        wantsRequest = true
    }

    /// The page of all projects is on screen. Without any, the start of the first one is there instead.
    var isAtProjects: Bool { document == nil && opening == nil && page == .projects && !projects.isEmpty }
    /// The page of finished models is on screen.
    var isAtExamples: Bool { document == nil && opening == nil && page == .examples }

    /// The page of all artifacts is on screen.
    var isAtArtifacts: Bool { document == nil && opening == nil && page == .artifacts }

    /// Leave the open project for the page of artifacts.
    func showArtifacts() async {
        await turn(to: .artifacts)
        bringBackUnplaced()
    }

    /// Leave the open project for the page of all of them.
    func showProjects() async {
        await turn(to: .projects)
        bringBackUnplaced()
    }

    /// Leave the open project for the page of examples. A request that asked for them ends by itself, and shows its
    /// answer there.
    func showExamples(isAsked: Bool = false) async {
        if isAsked { putAway(agent) }
        await turn(to: .examples)
        if !isAsked { bringBackUnplaced() }
    }

    /// The page first, so that no other is seen in between. An open list slides away once the page is behind it, because
    /// a page that is laid out while something slides holds it up.
    private func turn(to page: Page) async {
        let patience = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(0.2)) } catch { return }
            self?.isDrawerOpen = false
        }
        defer {
            patience.cancel()
            isDrawerOpen = false
        }
        self.page = page
        // Without a project there is nothing to leave: what the assistant was asked there goes on in sight.
        if document != nil || page == .new { await close() } else { fillIn() }
        // One picture of the screen.
        if isDrawerOpen { try? await Task.sleep(for: .milliseconds(16)) }
    }

    /// Open a copy of an example, so that anything can be changed in it.
    /// - Parameter stops: It takes the place of what the assistant is making.
    func open(_ example: Example, inPlaceOfWork stops: Bool = false) async throws {
        guard let folder = example.folder else { throw AppError.noExample }
        let project = Project(name: example.name, entry: example.entry, with: agent.seed)
        // Made for the request that this takes the place of, with nothing in it but that.
        let early = document.flatMap { stops && $0.isEmpty && $0.project.chat.count(where: { $0.role == .person }) == 1 ? $0.project : nil }
        opening = project.id
        defer { opening = nil }
        await stepAway(stops: stops)
        if let early { await delete(early) }
        if peek?.piece == .example(example.id) { peek?.project = project.id }
        try await store.add(project, from: folder)
        try await open(project)
    }

    /// Open a copy of what a link names.
    func open(_ linked: LinkedProject) async throws {
        try await store.add(linked.project, linked.files)
        opening = linked.project.id
        defer { opening = nil }
        await stepAway()
        try await open(linked.project)
    }

    /// Show a project: the copy that is open already, with whoever works on it, or the one on disk.
    func open(_ project: Project) async throws {
        let project = projects.first { $0.id == project.id } ?? project
        switch wayToOpen(held: held(project.id), isPerson: true) {
        case .wait:
            await saved(project.id)
            try await open(project)
        case .refuse: throw AppError.atWork
        case .takeBack:
            guard session(of: project.id) !== agent else { return }
            await stepAway()
            // Its work may have ended meanwhile.
            guard let session = session(of: project.id), session.document != nil, session.closing == nil else { return try await open(project) }
            bringBack(session)
        case .load:
            let project = try await downloaded(project)
            let files = try await store.files(of: project)
            // The one before stays on the screen until this one takes its place, so that nothing is empty in between.
            let before = await stepAway(staysInSight: opensBeside(available: UInt64(max(0, EngineHost.available))))
            // What the assistant said last there is shown again.
            if let session = session(of: project.id), session !== agent { bringBack(session) }
            do { try await open(project, files: files, in: agent, inPlaceOf: before) } catch {
                if let before {
                    if document === before { agent.letGo() }
                    sayFarewell(to: before)
                }
                throw error
            }
        }
    }

    /// Open a project for the assistant, which goes on there. The screen follows when it shows that assistant.
    func open(_ project: Project, in session: AgentSession) async throws {
        guard session.document?.id != project.id else { return }
        if wayToOpen(held: held(project.id), isPerson: false) == .wait { await saved(project.id) }
        guard wayToOpen(held: held(project.id), isPerson: false) == .load else { throw AppError.atWork }
        // As it was saved, and not as it was before it closed.
        let project = try await downloaded(projects.first { $0.id == project.id } ?? project)
        let files = try await store.files(of: project)
        // What another one said there last is in the project's conversation.
        behind.removeAll { $0 !== session && $0.project == project.id && $0.document == nil }
        try await open(project, files: files, in: session)
    }

    /// - Parameter before: The project that is still on the screen, and leaves it when this one comes.
    private func open(_ project: Project, files: [ProjectFile], in session: AgentSession, inPlaceOf before: ModelDocument? = nil) async throws {
        guard let renderer else { throw AppError.noGraphics }
        guard session === agent || behind.contains(where: { $0 === session }) else { throw AppError.left }
        guard wayToOpen(held: held(project.id), isPerson: false) == .load else { throw AppError.atWork }
        arriving.insert(project.id)
        defer {
            arriving.remove(project.id)
            if opening == project.id { opening = nil }
        }
        if session === agent {
            measurements.began("opening a project")
            if !isVisiting { isDrawerOpen = false }
            opening = project.id
        }
        stopFilling()
        touched = nil
        if before == nil {
            putAway(session)
            // Without room for two engines the one before has to be gone first.
            if !opensBeside(available: UInt64(max(0, EngineHost.available))) { await farewelled() }
        }
        let scene = ready.take(project)
        // Not on the main thread, which has the screen to move.
        let engine = await EngineHost.start(project, files: files, showing: scene, on: renderer.device)
        let document = try await ModelDocument.load(
            project, files: files, store: store, measurements: measurements, on: renderer.device, engine: engine, scene: scene
        )
        guard session === agent || behind.contains(where: { $0 === session }) else {
            document.stop()
            throw AppError.left
        }
        await document.saveNow()
        if document.hasLost {
            problem = "Some of the history of “\(project.name)” was damaged and could not be read. The model is as its files have it. Ideas and things beside it may be missing."
        }
        document.onRest = { [weak self] document in
            self?.measurements.began("drawing its pictures")
            // First, because it is quick: a project that is left then has its picture already.
            await self?.photograph(document)
            guard !Task.isCancelled, !document.isPictured, let scene = document.scene, await self?.picture(scene, of: document.id) == true else { return }
            document.isPictured = true
        }
        document.keeper.author = { [account] in VersionAuthor(account) }
        document.keeper.signer = { [weak self] in self?.signer() ?? VersionSigner() }
        document.keeper.works = { [weak self, weak document] project, files in
            // One that did not build before says nothing about what was brought in.
            guard let self, document?.failure == nil, document?.isEmpty == false else { return true }
            return await tryOut(project, files) != nil
        }
        document.keeper.isBusy = { [weak self, weak document] in
            guard let document else { return false }
            return document.isHeld || self?.session(of: document.id)?.isAtWork == true
        }
        session.take(document)
        if session === agent { page = .projects }
        document.open()
        if let before { sayFarewell(to: before) }
        await session.meet(document)
        await reload()
        sync(document)
    }

    // MARK: - Other devices

    /// The account whose cloud keeps the projects, if the person wants that.
    private var cloudOwner: String? {
        #if DEBUG
        if let pretended { return pretended }
        #endif
        return flags.contains(.syncing) && account.isSignedIn ? account.id : nil
    }

    #if DEBUG
    /// An account for the photographs of CI, where nobody can sign in.
    @ObservationIgnored private var pretended: String?

    /// What the cloud lists for that account, without asking it. Returns once every picture is where it belongs.
    func pretend(_ listed: [CloudProject], of owner: String) async {
        (pretended, cloud) = (owner, listed)
        await reload()
        await previewing?.value
        exchangePreviews()
        await previewing?.value
    }
    #endif

    /// Send an open project's versions there and bring in those of other devices.
    private func sync(_ document: ModelDocument) {
        document.keeper.onDeleted = { [weak self, id = document.id, name = TauPlace.id(of: document.project)] stays in Task { await self?.wasDeleted(id, name, stays: stays) } }
        guard let owner = cloudOwner, goesToCloud(hasOwner: true, account: account(of: document.project), isTaus: document.project.isTaus == true)
        else { return document.keeper.use(nil) }
        if document.project.cloudAccount == nil {
            document.note { $0.cloudAccount = owner }
            list(document.project)
        }
        document.keeper.use(place(of: document.project))
    }

    private func place(of project: Project) -> TauPlace {
        TauPlace(project: TauPlace.id(of: project), name: project.name, cloud: TauCloud(account: account))
    }

    /// Bring what others changed on GitHub into a project, open or not. Returns whether the person is asked about something.
    func bring(_ news: Elsewhere, into id: UUID) async throws -> Bool {
        await saved(id)
        if let document = session(of: id)?.document {
            let asks = try await document.keeper.bring(news)
            await document.saveNow()
            return asks
        }
        let keeper = VersionKeeper(of: id, in: store)
        (keeper.author, keeper.signer) = ({ [account] in VersionAuthor(account) }, { [weak self] in self?.signer() ?? VersionSigner() })
        keeper.works = { [weak self] project, files in await self?.tryOut(project, files) != nil }
        defer { keeper.stop() }
        let asks = try await keeper.bring(news)
        await reload()
        return asks
    }

    /// The other projects on this device that have parts of their own, the last changed first.
    func projectsWithParts(besides id: UUID) async -> [ProjectWithParts] {
        var found: [ProjectWithParts] = []
        for project in projects where project.id != id && elsewhere[project.id] == nil {
            if let parts = await store.ownParts(of: project.id) { found.append(ProjectWithParts(project: project, parts: parts)) }
        }
        return found
    }

    /// What another project on this device has. Its newest version is what is read, so there is one of what it has now first, unless
    /// somebody is in the middle of something there.
    func partsSource(of project: Project) async throws -> PartsSource {
        await saved(project.id)
        if let document = session(of: project.id)?.document {
            await document.saveNow()
            await document.keeper.record()
        } else {
            let keeper = VersionKeeper(of: project.id, in: store)
            (keeper.author, keeper.signer) = ({ [account] in VersionAuthor(account) }, { [weak self] in self?.signer() ?? VersionSigner() })
            await keeper.record()
            keeper.stop()
        }
        return try await store.partsSource(of: project.id, named: project.name, as: TauPlace.id(of: project))
    }

    /// Somebody signed in or out, or changed their mind about it.
    func syncAll() async {
        // Versions have the account's name in them, which older versions of the app did not keep.
        if account.isSignedIn, account.id == nil { await account.loadName() }
        documents.forEach(sync)
        await lookAround()
    }

    /// Other devices may have sent something. The service says nothing by itself, so it is asked now and then.
    func lookForNews() async {
        for round in 0... {
            await document?.keeper.look()
            if document == nil || isListShown || round.isMultiple(of: 4) { await lookAround() }
            do { try await Task.sleep(for: .seconds(15)) } catch { return }
        }
    }

    /// Learn which projects there are on other devices, and which were deleted there or here.
    private func lookAround() async {
        guard let owner = cloudOwner else {
            if !elsewhere.isEmpty { await reload() }
            previewing?.cancel()
            await previewing?.value
            return await previews.forget()
        }
        let tau = TauCloud(account: account)
        guard let listed = try? await tau.projects(), owner == cloudOwner else { return }
        for project in listed where gone.contains(project.id) && project.canDeleteCloud { try? await tau.delete(project.id) }
        if listed != cloud {
            cloud = listed
            await tellApart(listed, of: owner)
            await reload()
        }
        exchangePreviews()
        let names = Set(listed.map(\.id))
        // One that is missing there may never have been sent, or be another account's. Only a deletion says that it is one.
        for project in projects where project.cloudAccount == owner && !names.contains(TauPlace.id(of: project)) {
            guard await (try? tau.isDeleted(TauPlace.id(of: project))) == true else { continue }
            // Whether it has something that was never sent shows only once its last change is on the disk.
            await saved(project.id)
            if let keeper = session(of: project.id)?.document?.keeper {
                await keeper.wasDeleted()
                continue
            }
            let keeper = VersionKeeper(of: project.id, in: store)
            keeper.onDeleted = { [weak self] stays in Task { await self?.wasDeleted(project.id, TauPlace.id(of: project), stays: stays) } }
            await keeper.wasDeleted()
        }
    }

    /// Send the pictures of this device's projects and get those of the others. One round at a time: what it misses is for
    /// the next.
    private func exchangePreviews() {
        guard previewing == nil, let owner = cloudOwner else { return }
        let there = Set(cloud.filter(\.isOpen).map(\.id))
        let own = projects.filter { elsewhere[$0.id] == nil && $0.cloudAccount == owner && there.contains(TauPlace.id(of: $0)) }
            .map { Previews.Own(name: TauPlace.id(of: $0), picture: store.thumbnail(of: $0.id)) }
        let others = projects.compactMap { elsewhere[$0.id] }
        previewing = Task { [weak self, previews, previewPlace] in
            await previews.exchange(own, others, with: previewPlace, of: owner) { [weak self] id in self?.photos[id, default: 0] += 1 }
            self?.previewing = nil
        }
    }

    /// Rev0 shows only what was made in Rev0. A project of this device that was made in Tau is kept on the disk and not shown.
    private func tellApart(_ listed: [CloudProject], of owner: String) async {
        let there = Dictionary(listed.map { ($0.id, $0) }) { first, _ in first }
        for project in await store.all() where project.cloudAccount == owner {
            guard let place = there[TauPlace.id(of: project)], let isOurs = place.isOurs else { continue }
            // One that came from there has the id that its name there gives. Any other was made here.
            switch madeWhere(isOurs: isOurs, cameFromThere: place.here == project.id, isHidden: project.isTaus == true) {
            case .claim: try? await TauCloud(account: account).register(place.id, project.name)
            case .show: await set(nil, for: project.id)
            case .hide: await set(true, for: project.id)
            case .known: break
            }
        }
    }

    private func set(_ isTaus: Bool?, for id: UUID) async {
        await saved(id)
        if let document = session(of: id)?.document {
            document.note { $0.isTaus = isTaus }
            return sync(document)
        }
        guard var project = try? await store.again(id).0 else { return }
        project.isTaus = isTaus
        try? await store.save(project, writing: [:], removing: [])
    }

    /// A project was deleted on another device. It goes here too, or stays as a project of its own because it has something
    /// that was never sent. `name` is the one it had in the cloud: whoever hears of the deletion twice changes nothing the
    /// second time.
    private func wasDeleted(_ id: UUID, _ name: String, stays: Bool) async {
        cloud.removeAll { $0.id == name }
        guard let project = project(id), TauPlace.id(of: project) == name else { return }
        guard stays else {
            let isOpen = document?.id == id
            await remove(project)
            if isOpen { problem = "“\(project.name)” was deleted on another device." }
            return
        }
        await note(id) { if TauPlace.id(of: $0) == name { $0.cloudProject = TauPlace.id(of: UUID()) } }
        if let document = session(of: id)?.document {
            sync(document)
            // The list is read from the disk.
            await document.saveNow()
        }
        await reload()
    }

    /// Signs versions with this device's key for whoever is signed in. It is read again for each, away from the screen,
    /// because the device may have got a new one.
    private func signer() -> VersionSigner {
        // Without knowing whose they are, the keys would be made for nobody.
        guard flags.contains(.signatures), let owner = account.id, account.isSignedIn else { return VersionSigner() }
        let author = VersionAuthor(account)
        return VersionSigner(
            sign: { (try? SigningKeys.own(for: owner).sign(version: $0)) ?? $0 },
            seal: { try SigningKeys.own(for: owner).seal($0, who: "\(author.name) <\(author.mail)>") }
        )
    }

    /// Pictures of the open model as it is shown, and as another device has it.
    func pictures(of question: OtherVersion, in document: ModelDocument) async -> (shown: UIImage?, other: UIImage?) {
        await document.settled()
        guard let renderer else { return (nil, nil) }
        func picture(_ scene: ModelScene?) async -> UIImage? { if let scene { await renderer.still(of: scene, size: 512) } else { nil } }
        let shown = await picture(document.scene)
        guard let (project, files) = try? await store.other(question, of: document.id) else { return (shown, nil) }
        return (shown, await picture(await tryOut(project, files)))
    }

    /// What the other version says of who makes the parts where this one says something else, such as “Rafter: Carpenter, and there Shed saw”.
    func factsApart(_ question: OtherVersion, in document: ModelDocument) async -> [String] {
        guard question.files.contains(where: { $0.path == PartFacts.file }), let (_, files) = try? await store.other(question, of: document.id) else { return [] }
        return bomDifferences(here: await document.facts(), there: files.first { $0.path == PartFacts.file }?.bytes)
    }

    /// Build a model that is not the open one. It has an engine of its own for as long as that takes.
    private func tryOut(_ project: Project, _ files: [ProjectFile]) async -> ModelScene? {
        guard let renderer, let text = files.first(where: { $0.path == project.start })?.bytes.flatMap({ String(data: $0, encoding: .utf8) }) else { return nil }
        let engine = EngineHost(device: renderer.device, project: project, files: files)
        defer { engine.stop() }
        return try? await engine.build(source: text, overrides: project.overrideList)
    }

    /// A project of another device is brought here before anything is done with it.
    private func downloaded(_ project: Project) async throws -> Project {
        guard let there = elsewhere[project.id] else { return project }
        guard let owner = cloudOwner else { throw AccountError.signedOut }
        let project = try await store.download(there, from: place(of: project), of: owner)
        // Before its place in the list is that of a project that is here, so that its picture never goes.
        if let picture = await previews.take(there) { try? await store.saveThumbnail(picture, of: project.id) }
        elsewhere[project.id] = nil
        if let index = projects.firstIndex(where: { $0.id == project.id }) { projects[index] = project }
        noteWritten(project.id, since: noteAhead(project.id))
        return project
    }

    /// Opens the project as it is now, for whoever may open it in Tau. `nil` while Tau does not have all of it.
    func link(to project: Project) async -> URL? {
        let document = session(of: project.id)?.document
        // A change waits a moment before it is saved, and a version has only what is saved.
        await document?.saveNow()
        let name: String? = if let document { await document.keeper.linkName() } else { try? await store.linkName(of: project.id) }
        guard let name, let path = versionLinkPath(link: VersionLink(host: .tau, repository: TauPlace.id(of: project), version: name, folder: "")) else { return nil }
        return URL(string: path, relativeTo: Configuration.web)?.absoluteURL
    }

    /// Why an open project is not sent to other devices, if the person can do something about it.
    func trouble(in project: UUID) -> VersionKeeper.Trouble? { session(of: project)?.document?.keeper.trouble }

    /// What is lost when projects are deleted, for the question before it.
    func loss(of projects: [Project]) -> String {
        let told = projects.reduce(nil as DeletionTold?) { told, project in
            let canDelete = cloud.first { $0.id == TauPlace.id(of: project) }?.canDeleteCloud
            return deletionTold(soFar: told, next: deletion(account: account(of: project), canDelete: canDelete, hasSource: project.source != nil))
        }
        let it = projects.count == 1 ? "It" : "They"
        return switch told {
        case .mixed: "Some of them will be gone for good, here or on all your devices. This cannot be undone."
        case .same(.everywhere): "\(it) will be deleted on all your devices. This cannot be undone."
        case .same(.cloudKeeps): "What is in Tau Cloud and on other devices stays there."
        case .same(.gitHubKeeps): "What you have not sent to GitHub is lost, and this cannot be undone. On GitHub everything stays as it is."
        case .same(.gone), nil: "\(it) exist\(projects.count == 1 ? "s" : "") only on this device, so this cannot be undone."
        }
    }

    /// Whose cloud has a project, next to whoever is signed in.
    private func account(of project: Project) -> ProjectAccount {
        project.cloudAccount.map { $0 == cloudOwner ? .owner : .other } ?? .nobody
    }

    /// Leave the open project. The assistant goes on there if it is at work, and otherwise all of its memory comes back.
    func close() async {
        await stepAway()
        fillIn()
    }

    /// Let go of one project at once. It is saved while the next thing is on the screen already.
    private func putAway(_ session: AgentSession) {
        guard let document = session.document else { return }
        if session === agent { closeViews() }
        document.stop()
        session.letGo()
        sayFarewell(to: document)
    }

    /// Save a project that has left the screen.
    private func sayFarewell(to document: ModelDocument) {
        let id = document.id
        // The list has it as it is now, before the disk does.
        let change = noteAhead(id)
        relist(document.filed)
        farewells[id] = Task { [weak self] in
            await self?.keep(document)
            // What was on its way when it was left is in it now, before anybody can open it again.
            self?.relist(document.filed)
            self?.noteWritten(id, since: change)
            self?.farewells[id] = nil
            self?.setAside(document)
            await self?.reload()
        }
    }

    /// Wait until everything that was left is on the disk.
    private func farewelled() async { for farewell in farewells.values { await farewell.value } }

    /// Wait until a project that is closing is on the disk.
    private func saved(_ id: UUID) async {
        await session(of: id)?.closing?.value
        await farewells[id]?.value
    }

    /// What stays of a project that is closed and saved: its model for a while, and its turning picture.
    private func setAside(_ document: ModelDocument) {
        guard let scene = document.scene else { return }
        if document.failure == nil, !document.isBuilding, document.isMain { ready.keep(scene, of: document.project) }
        if !document.isPictured, document.isMain { drawLater(scene, of: document.id) }
    }

    private func drawLater(_ scene: ModelScene, of id: UUID) {
        let before = picturing
        picturing = Task { [weak self] in
            await before?.value
            _ = await self?.picture(scene, of: id)
        }
    }

    private func closeViews() {
        panel = nil
        isComparing = false
        closeSessions()
        isInRoom = false
    }

    /// Its picture on the page of projects, for one that stays open off the screen. It is of the main one, never of an idea.
    private func photograph(_ document: ModelDocument) async {
        let revision = document.revision
        // The system takes the graphics processor away from an app that has left the screen. It is drawn once it is back.
        guard document.isMain, !document.isPhotographed, !Host.isInBackground, let scene = document.scene, let picture = await renderer?.thumbnail(of: scene, size: 512) else { return }
        do { try await store.saveThumbnail(picture, of: document.id) } catch { return }
        // It may have changed while it was drawn. One that does not build shows how it was before.
        document.isPhotographed = revision == document.revision && !document.isBuilding && document.failure == nil
        photos[document.id, default: 0] += 1
        // In memory too, so that the page has it when it comes.
        if let still = still(of: .project(document.id)) { await stills.load([still]) }
        await previews.drew(TauPlace.id(of: document.project))
        exchangePreviews()
    }

    private func keep(_ document: ModelDocument) async {
        document.endGesture()
        await document.saveNow()
        await photograph(document)
        await document.close()
    }

    // MARK: - Work off the screen

    /// The assistant that has a project, or had it last.
    func session(of project: UUID) -> AgentSession? { agent.project == project ? agent : behind.first { $0.project == project } }

    /// What it is doing in a project, on the screen or off it.
    func activity(in project: UUID) -> Activity? { session(of: project)?.activity }

    /// What became of a request in a project that the person has not been back to.
    func news(in project: UUID) -> News? {
        guard let session = behind.first(where: { $0.project == project }), !session.isAtWork else { return nil }
        return session.problem != nil ? .waitsForYou : session.reply.isEmpty ? nil : .isReady
    }

    /// All that are open.
    private var documents: [ModelDocument] { ([agent] + behind).compactMap(\.document) }

    private func held(_ project: UUID) -> Held {
        if arriving.contains(project) { return .arriving }
        if farewells[project] != nil { return .closing }
        guard let session = session(of: project) else { return .nowhere }
        return session.closing != nil ? .closing : session.document != nil ? .open : .nowhere
    }

    /// Before anything else comes on the screen. The assistant goes on with the project it was asked in, never with the
    /// one that comes after it.
    ///
    /// With `staysInSight` a project at rest is returned and not put away, for the next one to take its place.
    @discardableResult private func stepAway(stops: Bool = false, staysInSight: Bool = false) async -> ModelDocument? {
        let left = agent
        let open = UInt32(behind.count(where: { $0.document != nil || $0.isAtWork }))
        let way: Leaving = stops && left.isAtWork ? .stop : wayToLeave(isAtWork: left.isAtWork, behind: open, available: UInt64(max(0, EngineHost.available)))
        if way != .goOn {
            // A long build would keep it waiting.
            if left.isWorking { left.document?.stop() }
            left.beginToLeave()
        }
        await conversation.end(goesOn: way == .goOn)
        // Somebody else was quicker.
        guard left === agent else { return nil }
        if way == .goOn {
            closeViews()
            if let document = left.document { relist(document.filed) }
            behind.append(left)
            front = AgentSession(app: self)
            if let document = left.document {
                document.stand(behind: true)
                // The next one need not wait for it.
                Task { await photograph(document) }
            }
            // It may have ended just now.
            if !left.isAtWork { cameToRest(left) }
            return nil
        }
        await left.leave()
        if way == .stop, !stops, let document = left.document {
            problem = "“\(document.project.name)” was interrupted, because too much is going on for this \(ThisDevice.name). Open it to go on."
        }
        if staysInSight, let document = left.document {
            closeViews()
            document.stop()
            return document
        }
        putAway(left)
        return nil
    }

    /// An assistant that worked off the screen has the screen again.
    private func bringBack(_ session: AgentSession) {
        behind.removeAll { $0 === session }
        front = session
        page = .projects
        session.document?.stand(behind: false)
    }

    /// A request that was made without a project, and has none yet, belongs to the page it was made on.
    private func bringBackUnplaced() {
        guard document == nil, !agent.isAtWork, let session = behind.last(where: { $0.project == nil }) else { return }
        let page = page
        bringBack(session)
        self.page = page
    }

    /// An assistant has nothing more to do. If the person is elsewhere, its project is put away and keeps only its answer.
    func cameToRest(_ session: AgentSession) {
        tellOfRest(session)
        // What it did is one version, which does not wait for the next change.
        if let document = session.document {
            Task {
                await document.saveNow()
                await document.keeper.record()
            }
        }
        guard session !== agent, session.document != nil else { return }
        session.resting?.cancel()
        session.resting = Task { [weak self, weak session] in
            // The report of a thread may put it to work again at once.
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            guard let self, let session, session !== agent, !session.isAtWork, session.closing == nil, let document = session.document else { return }
            session.closing = Task {
                await session.rest()
                await document.settled()
                await keep(document)
                setAside(document)
                // First, because from then on the list says how the project is.
                relist(document.filed)
                // A reading that began before it was saved does not count for it.
                noteWritten(document.id, since: noteAhead(document.id))
                session.letGo(ofPlace: false)
                await reload()
                session.closing = nil
                fillIn()
            }
        }
    }

    /// The system needs memory for something else.
    func releaseEngines() async { for document in documents { await document.releaseMemory() } }

    func rename(_ document: ModelDocument, to name: String) {
        document.rename(name)
        list(document.project)
    }

    func pin(_ project: Project, _ isPinned: Bool) async {
        await note(project.id) { $0.pinned = isPinned ? true : nil }
    }

    /// Stop all work in a project and let none begin, until the person resumes it.
    func pause(_ id: UUID) async {
        await session(of: id)?.closing?.value
        if agent.project == id {
            dictation.cancel()
            await conversation.end(goesOn: true)
        }
        await note(id) { $0.pause = ProjectPause() }
        session(of: id)?.pause()
    }

    /// What was under way when it was paused goes on. For that its project has to be open.
    func resume(_ id: UUID) async {
        await session(of: id)?.closing?.value
        guard let project = project(id), project.isPaused else { return }
        if project.pause?.request != nil, session(of: id)?.document == nil {
            do { try await open(project) } catch { return problem = message(for: error) }
        }
        await note(id) { $0.pause = nil }
        await session(of: id)?.resume()
    }

    /// Change what is written down about a project, open or not.
    func note(_ id: UUID, _ change: (inout Project) -> Void) async {
        // One that was just left is still being written.
        await saved(id)
        // One that is at work off the screen would write over what is written past it.
        if let document = session(of: id)?.document {
            document.note(change)
            return list(document.project)
        }
        guard var project = projects.first(where: { $0.id == id }) else { return }
        do { project = try await downloaded(project) } catch { return problem = message(for: error) }
        change(&project)
        // First, so that the next change starts from this one.
        let ahead = noteAhead(id)
        list(project)
        do { try await store.save(project, writing: [:], removing: []) } catch { problem = message(for: error) }
        noteWritten(id, since: ahead)
    }

    /// Give the assistant something to have with every request about a project.
    func add(_ item: ContextItem, _ data: Data, to id: UUID) async throws {
        guard let project = project(id) else { return }
        guard (project.context ?? []).count < ContextItem.limit else { throw ContextError.full }
        _ = try await downloaded(project)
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

    /// What is known about a project beside its values and the time of its last change, for views (see `ModelDocument.about`).
    func about(_ id: UUID) -> Project? { session(of: id)?.document?.about ?? projects.first { $0.id == id } }

    /// A project as it is now.
    func project(_ id: UUID) -> Project? { session(of: id)?.document?.project ?? projects.first { $0.id == id } }

    /// A project as its files have it, which an idea in front is no part of.
    func filed(_ id: UUID) -> Project? { session(of: id)?.document?.filed ?? projects.first { $0.id == id } }

    /// A project that was left, as it is now and where it belongs in the order.
    private func relist(_ project: Project) {
        guard let index = projects.firstIndex(where: { $0.id == project.id }), projects[index] != project else { return }
        var projects = projects
        projects[index] = project
        self.projects = projects.sorted { $0.updatedAt > $1.updatedAt }
    }

    /// Show what was changed without reading every project again.
    private func list(_ project: Project) {
        guard let index = projects.firstIndex(where: { $0.id == project.id }) else { return }
        projects[index].name = project.name
        projects[index].pinned = project.pinned
        projects[index].pause = project.pause
        projects[index].instructions = project.instructions
        projects[index].context = project.context
        projects[index].team = project.team
        projects[index].variants = project.variants
        projects[index].design = project.design
        projects[index].made = project.made
        projects[index].model = project.model
        projects[index].effort = project.effort
        (projects[index].modelSince, projects[index].said) = (project.modelSince, project.said)
        (projects[index].threadsModel, projects[index].threadsSince) = (project.threadsModel, project.threadsSince)
        (projects[index].onlyModel, projects[index].onlySince) = (project.onlyModel, project.onlySince)
        projects[index].cloudAccount = project.cloudAccount
        projects[index].cloudProject = project.cloudProject
    }

    /// Delete a project, on every device that has it.
    func delete(_ project: Project) async {
        // The list may not have its newest name there yet.
        let project = self.project(project.id) ?? project
        if account(of: project) == .owner { gone.insert(TauPlace.id(of: project)) }
        await remove(project)
        // The other devices hear of it when there is a connection.
        Task { await lookAround() }
    }

    /// Delete a project on this device.
    private func remove(_ project: Project) async {
        // What was not sent yet is not wanted there any more.
        session(of: project.id)?.document?.keeper.use(nil)
        await farewells[project.id]?.value
        if document?.id == project.id {
            await stepAway(stops: true)
            // It is written once more as it goes, and must not come back that way.
            await farewells[project.id]?.value
        } else if let session = session(of: project.id) {
            await session.closing?.value
            session.document?.stop()
            session.beginToLeave()
            await session.leave()
            session.letGo()
            behind.removeAll { $0 === session }
        }
        if peek?.piece == .project(project.id) { peek = nil }
        ready.forget(project.id)
        if elsewhere[project.id] == nil {
            do {
                try await store.delete(project.id)
                tests?.forget(project.id)
                // A reading that began before that would bring it back.
                projects.removeAll { $0.id == project.id }
                noteWritten(project.id, since: noteAhead(project.id))
            } catch { problem = message(for: error) }
        }
        await reload()
    }

    // MARK: - Turning pictures

    /// Draw a model from every side for the project list. Returns false when that was not possible now.
    private func picture(_ scene: ModelScene, of id: UUID) async -> Bool {
        // The system takes the GPU away from an app that has left the screen.
        guard let renderer, !Host.isInBackground, let pictures = await renderer.turntable(of: scene)
        else { return false }
        do { try await store.saveTurntable(pictures, of: id) } catch { return false }
        self.pictures[id, default: 0] += 1
        return true
    }

    /// Wait for the picture of the project that was closed last.
    func pictured() async {
        await farewelled()
        await picturing?.value
    }

    /// The model of a project or an example that nobody has open, to turn on its page. What was built before comes from the
    /// disk in a moment.
    private func model(of piece: Piece.ID) async -> ModelScene? {
        if case .project(let id) = piece, let document = session(of: id)?.document, document.isMain, let scene = document.scene { return scene }
        guard let picture = still(of: piece), let device = renderer?.device else { return nil }
        if let touched, touched.picture == picture { return touched.scene }
        let project: Project, files: [ProjectFile]?
        switch self.piece(piece) {
        case .project(let found): (project, files) = (found, try? await store.files(of: found))
        case .example(let example): (project, files) = (Project(name: example.name, entry: example.entry, with: nil), await example.files())
        case nil: return nil
        }
        guard let files, let scene = await unopened(project, files: files, on: device), !Task.isCancelled else { return nil }
        touched = (picture, scene)
        return scene
    }

    private func unopened(_ project: Project, files: [ProjectFile], on device: any MTLDevice) async -> ModelScene? {
        // Its files alone would show less than its picture.
        guard project.isMoreThanFiles == true else { return await EngineHost.model(of: project, files: files, on: device) }
        return await SceneKeeper.model(of: project, files: files, store: store, on: device)
    }

    private static let triedKey = "picturesTried"

    /// Projects from before there were turning pictures get theirs, one at a time, while none is open.
    private func fillIn() {
        // What the assistant does somewhere else needs the memory more.
        guard filling == nil, documents.isEmpty, opening == nil, let renderer else { return }
        filling = Task { [weak self] in
            // One that was just left is drawn as it goes.
            await self?.pictured()
            guard !Task.isCancelled else { return }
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
            let scene: ModelScene?
            if project.isMoreThanFiles == true {
                scene = await unopened(project, files: files, on: device)
            } else {
                let engine = EngineHost(device: device, project: project, files: files)
                fillingEngine = engine
                scene = try? await engine.build(source: text, overrides: project.overrideList)
            }
            var isDone = scene == nil
            if let scene, !Task.isCancelled { isDone = await picture(scene, of: project.id) }
            // Interrupted, not too much.
            if !isDone || Task.isCancelled && scene == nil { UserDefaults.standard.set(tried, forKey: Self.triedKey) }
            guard !Task.isCancelled else { return }
            fillingEngine = nil
        }
        // One that was cancelled has no say about the next.
        if !Task.isCancelled { filling = nil }
    }

    private func stopFilling() {
        filling?.cancel()
        filling = nil
        fillingEngine?.stop()
        fillingEngine = nil
    }

    // MARK: - Getting around

    /// Returns false when there is no way there, and then nothing on the screen has changed.
    func go(to destination: Destination) async -> Bool { await move(to: destination) == nil }

    /// Show a view, or say why it cannot be shown. What makes room for it is the core's to say (`screen_after`).
    func move(to destination: Destination) async -> WhyNowhere? {
        // It may have been edited a moment ago.
        if destination == .bench { await document?.bench.settled() }
        let ideas = destination == .compare ? await document?.past().views.count { $0.end == nil } ?? 0 : 0
        let facts = ScreenFacts(hasProject: document != nil, hasRoom: RoomCamera.isSupported, ideas: UInt32(ideas), hasCircuit: document?.bench.isCircuit == true)
        switch screenAfter(to: destination, on: onScreen, facts: facts) {
        case .nowhere(let why): return why
        case .here(let next):
            // On a wide screen the list has a place of its own.
            if destination == .projects { showsProjects = true }
            isDrawerOpen = next.hasList
            await show(next)
        case .allProjects(let next):
            await show(next)
            await showProjects()
        }
        return nil
    }

    /// What is on the screen now, as the core counts it.
    private var onScreen: OnScreen {
        let top: OnTop? = showsSettings ? .settings : projectInSettings != nil ? .projectSettings : reportsInSight != nil ? .reports : isComparing ? .ideas : nil
        return OnScreen(panel: panel, atSessions: isAtSessions, hasList: isDrawerOpen, inRoom: isInRoom, onTop: top)
    }

    private func show(_ next: OnScreen) async {
        if !next.atSessions { closeSessions() }
        if isInRoom != next.inRoom { isInRoom = next.inRoom }
        if panel != next.panel { panel = next.panel }
        showsSettings = next.onTop == .settings
        projectInSettings = next.onTop == .projectSettings ? document?.about : nil
        reportsInSight = next.onTop == .reports ? document.map { ReportsInSight(project: $0.id, name: nil) } : nil
        guard next.onTop == .ideas else { return isComparing = false }
        // They lie over the panel, which has to be there first.
        if !isComparing { try? await Task.sleep(for: .seconds(0.6)) }
        isComparing = true
    }

    /// Show the model as it was, beside its history, which has the way back.
    func look(like entry: ChatEntry) {
        if isAtSessions { closeSessions() }
        drawer = nil
        panel = .history
        Task { await document?.look(like: entry) }
    }

    /// Show what an agent saw. The conversation of a session makes room for it.
    func look(like sight: Vantage) {
        if isAtSessions { closeSessions() }
        drawer = nil
        panel = .history
        Task { await document?.look(like: sight) }
    }

    /// Something lies over the whole project, with every button of it.
    var isProjectCovered: Bool {
        showsSettings || projectInSettings != nil || reportsInSight != nil || showsCredit || showsThings || document?.checks.opened != nil
    }

    /// The button of a panel was pressed. `panel_pressed` in the core says what that does.
    func toggle(_ pressed: Panel) {
        measurements.began("opening or closing a panel")
        let next = panelPressed(pressed: pressed, on: onScreen)
        if isAtSessions, !next.atSessions { closeSessions() }
        panel = next.panel
    }

    /// Open a session on top of whatever the person looks at, so that the way back leads there.
    func open(_ session: TeamMember) { open(place: session) }

    /// Open the page of all sessions, in the same way.
    func showSessions() { open(place: nil) }

    func closeSessions() { follow(.closes) }

    /// Back to where the person was.
    func goBack(leaving left: Int? = nil) { follow(.goesBack(left: UInt32(max(left ?? trail.count - 1, 0)))) }

    private func open(place session: TeamMember?) {
        let isInFront = trail.last.map { $0.session === session } ?? false
        follow(.opens(isInFront: isInFront), to: session)
    }

    /// The core says what becomes of the trail (`trail_step`).
    private func follow(_ move: TrailMove, to session: TeamMember? = nil) {
        let step = trailStep(count: UInt32(trail.count), step: move)
        trail = trail.prefix(Int(step.keeps)) + (step.adds ? [SessionPlace(depth: trail.count, session: session)] : [])
        drawer = nil
    }

    /// Ask the person who they are. Closing the page is a choice, not a fault.
    func signIn() async {
        do {
            try await account.signIn()
            agent.signedIn()
        } catch {
            if (error as NSError).domain != "com.apple.AuthenticationServices.WebAuthenticationSession" { problem = message(for: error) }
        }
    }

    /// Open the conversation at what the assistant just said. The card over the bar has then done its work, unless it
    /// holds something to act on.
    func showReply() {
        // What went wrong is at the end, over the buttons that put it right.
        messageToShow = agent.isWorking || agent.problem != nil ? nil : document?.project.chat.last { $0.role != .person && $0.modelLine == nil }?.id
        panel = .conversation
        if !agent.isWorking, agent.problem == nil { agent.putAway() }
    }

    /// Open a project's reports, or one of them.
    func showReports(of project: UUID, at name: String? = nil) {
        if panel != .conversation { panel = nil }
        reportsInSight = ReportsInSight(project: project, name: name)
    }

    /// Open one of the list of all artifacts.
    func show(_ line: ArtifactShelf.Line) {
        if let report = line.report, let project = line.project {
            showReports(of: project.id, at: report.name)
        } else if let shown = line.shown {
            reportsInSight = ReportsInSight(project: line.project?.id ?? UUID(), shown: shown)
        }
    }

    func reportsChanged() { reportChanges += 1 }

    /// How a new model is to be written, for whoever writes it. The person's choice comes before what was picked for them.
    func kernelBrief(in session: AgentSession) -> String? { kernel.brief ?? session.making.brief }

    /// Which kernel builds exact shapes, where it is not the usual one: that of the open model, or that of a new one.
    private func exactBrief(in document: ModelDocument?) -> String? {
        let made = document.flatMap { $0.isEmpty ? nil : $0.project.isExact ? makerOf(text: $0.source) : .replicad }
        return (made ?? exactMaker).brief(isOpen: made != nil)
    }

    /// What models are to be designed for, for everyone who works on them. The rules for it are in the content pack.
    func designBrief(in session: AgentSession, picked: [String: PartWay]? = nil) -> String {
        let design = design(of: session.own)
        let open = session.document.flatMap { $0.isEmpty ? nil : $0.project.kernel }
        var lines = [design.brief]
        if !designSuits(design: design.rule, made: (open ?? kernel) == .openscad ? .solids : .either) {
            lines.append("OpenSCAD has no bends that can be laid flat and no STEP file for a workshop. Keep to one even thickness, and tell the person once that Replicad is what a part to be bent has to be made with.")
        }
        if design == .woodworking {
            let here = timberHere(region: Locale.current.region?.identifier ?? "")
            lines.append("The timber sold here is timber('\(here.market)')\(here.isKnown ? "" : ". The sizes sold where the person lives are not known, so say once that theirs may differ").")
        }
        if let picked = pickedBrief(picked ?? session.document?.picked ?? [:]) { lines.append(picked) }
        return lines.joined(separator: " ")
    }

    /// What the person is looking at, for the assistant. One that leads others gets the model's sizes, parts and parameters,
    /// and not its text.
    func screenDescription(for pick: ModelPick, in session: AgentSession, on now: ModelPage.Reading?, isLeading: Bool = false) -> String {
        let isInSight = session === agent
        let document = session.document
        // What it is told of is the model it works on, which need not be the one on the screen.
        let model: (any ModelInWords)? = now ?? document
        let isElsewhere = document.map { $0.view != now?.view ?? $0.view } ?? false
        var lines: [String] = []
        if let document, !isInSight {
            lines.append("You work on the project “\(document.project.name)”. The person has gone to another part of the app meanwhile and does not see it now.")
            lines.append(model?.summary(withSource: !isLeading) ?? "")
        } else if !isInSight {
            lines.append("The person has gone to another part of the app meanwhile. You have no project open. To make something new, create a project first.")
        } else if let document {
            let view = switch panel {
            case .parameters: "the model and its parameters, as sliders and switches"
            case .parts: "the model and the list of its parts"
            case .conversation: "this conversation, with the model behind it"
            case .history: "the model and the list of its steps and ideas"
            case .bench: "the model and the bench panel, which links to a board on their desk"
            case nil: "the model"
            }
            lines.append("The person has the project “\(document.project.name)” open and sees \(view).")
            if let session = self.session { lines.append("The \((agent.team?.word ?? .sessions).one) “\(session.title)” is open beside it.") }
            if isElsewhere { lines.append("They look at “\(document.idea ?? "Main")” at this moment. You work in “\(now?.idea ?? "Main")”, and what follows is about that one.") }
            if let idea = now == nil ? document.idea : now?.idea { lines.append("This is an idea of theirs, “\(idea)”, beside the main model. What you change is changed in the idea alone.") }
            if document.bench.isCircuit, panel == .bench || document.bench.shown.isLinked { lines.append(document.bench.inWords) }
            if isComparing { lines.append("The main model and its open ideas stand side by side, and they can keep one of them.") }
            if isInRoom { lines.append("The model stands in their room, seen through the camera.\(flags.contains(.debugging) ? " “Adjust brightness” in the menu at the top opens a slider for the light on it, which only they can move." : "")") }
            if let check = document.check.outcome, let field = document.check.field {
                lines.append("The model is coloured by a result, “\(field.name)” in \(field.unit), from a check of “\(check.name)”.")
            }
            if !showsLines { lines.append("They have turned the lines on its edges off.") }
            if !showsGrid { lines.append("They have turned the grid under it off.") }
            lines.append(model?.summary(withSource: !isLeading) ?? "")
            if !isElsewhere, let title = document.isolatedTitle { lines.append("Only the part “\(title)” is shown, without the rest of the model, which is all still there.") }
            if !isElsewhere, !document.parts.isEmpty, let title = document.selectedTitle {
                let names = document.parts.sorted().prefix(20).joined(separator: ", ")
                lines.append("They have selected the part “\(title)” (\(names)), and “this” or “it” most likely means it.")
            }
            if !isElsewhere, let selected = document.selectedText {
                lines.append("They have selected the part made by this statement, and “this” or “it” most likely means it:\n\(selected)")
            }
        } else if isAtProjects {
            lines.append("The person is on the page of all their projects, each with its picture; none is open. To make something new, create a project first.")
        } else if isAtExamples {
            lines.append("The person is on the page of examples: finished models, each with its picture, of which they can open a copy. No project is open. To make something new, create a project first.")
        } else if isAtArtifacts {
            let all = shelf.lines(.all)
            lines.append("The person is on the page of all artifacts: the reports of all their projects, with who can see each. No project is open. To write a report, change one or share it, open its project first.")
            let named = all.prefix(30).map { "“\($0.title)”, of the project \($0.place.name)\($0.project.map { " (\($0.id.uuidString))" } ?? ""): \($0.stand.words ?? "only who can open the project")" }
            lines.append(all.isEmpty ? "There are none yet." : "They see, newest first:\n" + named.joined(separator: "\n"))
        } else {
            lines.append("The person is at the start of something new; no project is open. To make something new, create a project first.")
        }
        if document == nil || (isInSight && isListShown), !projects.isEmpty {
            let list = projects.prefix(30).map { "\($0.id.uuidString) \($0.name)\($0.isPinned ? " (pinned)" : "")" }
            lines.append("Their projects\(document == nil ? "" : ", in the list on their screen"), newest first:\n" + list.joined(separator: "\n"))
        }
        // A model on the device has steps of its own and no tool for exact shapes.
        if !isLeading, let brief = ModelCatalog.isOnDevice(pick.model) ? kernel.brief : kernelBrief(in: session) { lines.append(brief) }
        if !isLeading, !ModelCatalog.isOnDevice(pick.model), let brief = exactBrief(in: document) { lines.append(brief) }
        if !ModelCatalog.isOnDevice(pick.model) { lines.append(designBrief(in: session, picked: now?.plain.picked)) }
        lines.append("The assistant's model is \(models.name(of: pick.model))\(models.choice(content.pack, in: document?.about) == nil ? ", which Auto picked for this request" : ""), with \(pick.effort.title.lowercased()) effort.")
        guard isInSight else { return "<screen>\n\(lines.joined(separator: "\n"))\n</screen>" }
        if showsSettings {
            lines.append("The settings are open on top\(settingsPage.map { ", at “\($0.title)”" } ?? ""). They hold: \(([.account] + SettingsPage.groups(in: self).joined()).map(\.title).joined(separator: ", ")).")
        }
        if showsSettings, settingsPage == .github { lines.append("There they connect their GitHub account and see its repositories. A tap on a repository opens the model in it as a project. Only they can connect it, disconnect it or open one.") }
        if let projectInSettings { lines.append("The settings of the project “\(projectInSettings.name)” are open on top: its name, your instructions and context for it, and what it has used.\(flags.contains(.debugging) ? " Under General is a debug zip of it, which only they can save or share." : "")\(projectInSettings.source == nil ? "" : " It came from GitHub, and under General they send their changes back and share a link to it. Only they can do that.")") }
        if let shown = reportsInSight?.shown {
            lines.append("The artifact “\(shown.artifact.title)” of the project “\(shown.project.name)” is open on top, with a switch that lets anyone with the link see it.")
        } else if let reportsInSight, let project = project(reportsInSight.project) {
            lines.append("The reports of the project “\(project.name)” are open on top\(reportsInSight.name.map { ", at the one called \($0)" } ?? ""): its pictures, its PDF, the files with it, and a switch that lets anyone with the link see it.")
        }
        if showsKnownAnswers, isAtExamples {
            lines.append("On top is the list of every kind of check that Rev0 can make, each with what it worked out for a question whose answer is known: \(KnownAnswers.ready.map(\.name).joined(separator: "; ")). A tap on one opens the example that shows it.")
        }
        if showsThings, document != nil { lines.append("The page of real things is open on top: phones, coins, tools and more at their real size, of which a tap puts one beside the model. You can do the same with place_beside.") }
        if showsCatalogue, document != nil { lines.append("The catalogue is open on top: screws, bearings, motors, boards and everything else that is bought or follows a standard, with a field to search in. A tap on the plus of one puts it beside the model. Its first row leads to the parts that their other projects have, and to those at a link that they paste. Only they can add one of these.") }
        if showsNeeded, document != nil { lines.append("The list of what there is to buy and to make for the model is open on top: every part with its number, what it is made from and who it goes to, the materials and boards to buy, and their machines and suppliers. A tap on a part says who makes or sells it, how it is made and what goes on the order. You say the same with assign_parts, and find_part with needed is the list.") }
        if let checks = document?.checks, checks.opened != nil {
            lines.append("The page of the model's checks is open on top: \(checks.said.words). It has each check with its number, its limit and when it ran. Only they can set a check aside.")
        }
        if showsCredit { lines.append("The page where they buy credit is open on top. Only they can buy; you cannot do it for them.") }
        return "<screen>\n\(lines.joined(separator: "\n"))\n</screen>"
    }
}

/// How a request ended that the person did not wait for.
nonisolated enum News {
    case isReady, waitsForYou
    var words: String { self == .isReady ? "The answer is ready" : "Waits for you" }
}

nonisolated enum AppError: LocalizedError {
    case noGraphics, noExample, atWork, left, noColors, comparing
    var errorDescription: String? {
        switch self {
        case .noGraphics: "This device cannot draw 3D models."
        case .atWork: "The assistant is at work in that project."
        case .left: "This project was closed."
        case .noColors: "This result has only numbers, and nothing to show on the model."
        case .comparing: "The checks are still being compared with the model. Try again in a moment."
        case .noExample: "That example is not in this version of the app."
        }
    }
}
