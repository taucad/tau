import Metal
import Observation
import os
import RevZeroCore
import SwiftUI

/// Views the assistant can take the person to.
enum Destination: String, CaseIterable {
    case model, parameters, parts, conversation, room, projects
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
    /// How often each project's picture was written since the app started, so that its tile reads it again.
    private(set) var pictures: [UUID: Int] = [:]
    private(set) var isLoaded = false
    private(set) var document: ModelDocument?
    var panel: Panel?
    /// The message the conversation goes to next.
    var messageToShow: ChatEntry.ID?
    var isInRoom = false
    /// Takes a picture of the room with the model in it, while the room is open.
    var roomPicture: (() async -> UIImage?)?
    var showsSettings = false
    var showsExamples = false
    var problem: String?
    var appearance = Appearance(rawValue: UserDefaults.standard.string(forKey: "appearance") ?? "") ?? .system {
        didSet { UserDefaults.standard.set(appearance.rawValue, forKey: "appearance") }
    }

    /// How new models are made.
    var kernel = Kernel(rawValue: UserDefaults.standard.string(forKey: "kernel") ?? "") ?? .auto {
        didSet { UserDefaults.standard.set(kernel.rawValue, forKey: "kernel") }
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
        return (open ?? kernel) == .replicad ? "replicad" : "openscad"
    }

    /// First, because it reads how much memory there is before anything takes some.
    let language = LanguageHost.shared
    let deviceModels = DeviceModels()
    let content = ContentLibrary()
    let models = ModelCatalog()
    let account = Account()
    let dictation = Dictation()
    let measurements = Measurements()
    @ObservationIgnored let store = ProjectStore()
    /// `nil` only where Metal is missing, which no supported device is.
    @ObservationIgnored let renderer = MTLCreateSystemDefaultDevice().flatMap { Renderer(device: $0) }
    @ObservationIgnored private(set) lazy var agent = AgentSession(app: self)
    @ObservationIgnored private(set) lazy var providers = Providers(
        hosted: HostedProvider(account: account), apple: AppleProvider(), downloaded: DownloadedProvider(library: deviceModels, host: language)
    )
    @ObservationIgnored private(set) lazy var conversation = Conversation(app: self)

    init() { models.join(providers, content) }

    // MARK: - Life cycle

    func start() async {
        language.app = self
        await measurements.start()
        await reload()
        #if DEBUG
        await Demo.run(in: self)
        #endif
        await content.refresh()
        await models.refresh()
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

    /// Open a copy of an example, so that anything can be changed in it.
    func open(_ example: Example) async throws {
        guard let folder = example.folder else { throw AppError.noExample }
        let project = Project(name: example.name, entry: example.entry)
        try await store.add(project, from: folder)
        try await open(project)
    }

    private func open(_ project: Project, files: [ProjectFile]) async throws {
        guard let renderer else { throw AppError.noGraphics }
        await close()
        let document = ModelDocument(project: project, files: files, store: store, device: renderer.device, measurements: measurements)
        await document.saveNow()
        self.document = document
        document.open()
        await reload()
    }

    /// Leave the open project and give back all of its memory.
    func close() async {
        guard document != nil else { return }
        panel = nil
        isInRoom = false
        document?.stop()
        await keep()
        document = nil
        await reload()
    }

    private func keep() async {
        guard let document else { return }
        let picture = document.scene.flatMap { renderer?.thumbnail(of: $0, size: 512) }
        await document.close(thumbnail: picture)
        if picture != nil { pictures[document.id, default: 0] += 1 }
    }

    func delete(_ project: Project) async {
        if document?.id == project.id {
            document?.stop()
            document = nil
        }
        do { try await store.delete(project.id) } catch { problem = message(for: error) }
        await reload()
    }

    // MARK: - Getting around

    /// Returns false when the view needs an open project and there is none.
    func go(to destination: Destination) async -> Bool {
        showsSettings = false
        showsExamples = false
        if destination == .projects {
            await close()
            return true
        }
        guard document != nil else { return false }
        // A panel opens over the room as well as over the model.
        if destination == .room || destination == .model { isInRoom = destination == .room }
        switch destination {
        case .parameters: panel = .parameters
        case .parts: panel = .parts
        case .conversation: panel = .conversation
        case .model, .room, .projects: panel = nil
        }
        return true
    }

    /// The button of a panel opens it, and closes it again.
    func toggle(_ panel: Panel) { self.panel = self.panel == panel ? nil : panel }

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
        } else {
            lines.append("The person is on their project list; no project is open. To make something new, create a project first.")
            if !projects.isEmpty {
                lines.append("Their projects, newest first:\n" + projects.prefix(30).map { "\($0.id.uuidString) \($0.name)" }.joined(separator: "\n"))
            }
        }
        if let brief = kernel.brief { lines.append(brief) }
        lines.append("The assistant's model is \(models.name(of: pick.model))\(models.choice(content.pack) == nil ? ", which Auto picked for this request" : ""), with \(pick.effort.title.lowercased()) effort.")
        if showsSettings { lines.append("The settings are open on top: account, appearance, licences, and Speed, which times Rev0 on this device and makes a report to share.") }
        if showsExamples { lines.append("The list of examples is open on top: finished models they can open a copy of.") }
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
