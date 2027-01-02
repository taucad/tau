import Foundation
import Metal
import RevZeroCore
import os

/// Something that is done to a project's scene, in the view that whoever asks has in front of them.
nonisolated enum SceneAsk: Sendable {
    /// The person's own.
    case change(SceneChange)
    /// An agent's, who was shown this version.
    /// `reads` are things it goes by and does not change. `tested` are the cameras that the change was tried with.
    case write(SceneChange, at: String, reads: [SceneThing] = [], by: SceneAuthor, tested: SceneTest)
    /// The finger comes down on these, moves them, and lifts.
    case hold([SceneThing]), drag(SceneChange), lift
    /// The app names the version when it presses for the person: at any other the press does nothing.
    case undo(at: String?), redo(at: String?)
    case propose(SceneProposal, by: SceneAuthor?)
    /// Back to an earlier version, as one step.
    case restore(String)
    /// The same for an agent, who was shown everything of the version `at`.
    case takeBack(String, at: String, by: SceneAuthor)
    /// Show another version, or the newest again. Nothing in the scene changes.
    case look(String?)
    /// An idea is an alternative to what it is started from. The screen stays where it is.
    case fork(name: String, at: String?, by: SceneAuthor?)
    case show, close(by: SceneAuthor?)
    /// `parts` is what the person chose where both have other states of the same parts.
    case adopt(regardless: Bool, by: SceneAuthor?, parts: [PartsChoice] = [])

    /// Whether an agent asks. What the person holds then stays in their hand.
    var isAgents: Bool {
        switch self {
        case .write, .takeBack: true
        case .propose(_, let author), .fork(_, _, let author), .close(let author), .adopt(_, let author, _): author != nil
        case .change, .hold, .drag, .lift, .undo, .redo, .restore, .look, .show: false
        }
    }
}

/// An agent that changes the scene, by the name people know it by, and the message of the person it does it for.
nonisolated struct SceneAuthor: Sendable {
    static let assistant = "Assistant"

    var name: String
    /// The message's `ChatEntry.id`.
    var request: UUID
    /// Its number among the project's agents. The assistant is 0.
    var number: UInt32 = 0

    /// What the scene calls a message.
    static func token(of request: UUID) -> String { request.uuidString.replacing("-", with: "").lowercased() }
}

/// Something that an agent wants to stand beside another thing.
nonisolated struct ScenePlacing: Sendable {
    enum Thing: Sendable {
        /// Without files its model is in the project already. `traits` is what else is said of it.
        case new(name: String, path: String, files: [ProjectFile], traits: [SceneTrait])
        /// A part of the catalogue with its choices. Its files come along, and the project's list of parts says so.
        /// One of another project says where it is taken from.
        case part(name: String, part: String, values: [ParameterOverride], theirs: PartsBringing? = nil)
        case there(item: String)
    }

    var thing: Thing
    var beside: String
    var side: SceneSide
    /// Between their boxes, in millimetres.
    var gap: Double
}

/// A part of another project on its way into this one.
nonisolated struct PartsBringing: Sendable {
    let source: PartsSource
    let part: String
    /// What the person chose when the two projects had something else under one name.
    var way: PartsRemedy?
    /// The other project is on this device and can be opened.
    let isNear: Bool
}

/// A change that was measured and has not landed, with what it was worked out from.
nonisolated struct SceneProposal: Sendable {
    /// The cameras that its shape is seen with.
    fileprivate var tested: SceneTest
    fileprivate(set) var version: String
    fileprivate var read: [SceneThing]
    fileprivate(set) var change: SceneChange
    /// The thing that is placed.
    fileprivate(set) var item: String
    /// What it was in that version, which takes the change back.
    var former: [SceneTrait]
    /// Of the thing that is placed, along the scene's axes in millimetres.
    var size: [Double]
    /// What the kernel said is wrong with its shape.
    var wrong: [String]
    /// The things that have no shape now, so nobody can say whether it stands in their way.
    var unseen: [String]
}

nonisolated enum SceneSearch: Sendable {
    case found(SceneProposal)
    case nowhere(SceneSpot)
    /// Another file has this path.
    case taken
    /// The part cannot be taken, and why, for the person.
    case refused(String)
    case impossible
}

/// What a wish for parts comes to.
nonisolated enum PartsPlan: Sendable {
    /// It was built where nobody sees it, and everything that had a shape has one still.
    case ready(SceneProposal)
    /// Why nothing changes, for the person.
    case refused(String)
}

/// What the person sees of the project's parts: those that are not built, and those that the catalogue has newer.
nonisolated struct PartsState: Equatable, Sendable {
    var troubles: [PartsTrouble] = []
    var offers: [PartsOffer] = []
}

/// What a project says of its parts, its purchases and who makes or sells them (docs/decisions/bill-of-materials.md). The core
/// reads, writes and brings together the file.
nonisolated enum PartFacts {
    static let file = "bom.json"
    /// Given to no one on purpose.
    static let nobody = "nobody"
}

/// A project's model in words: its files and values.
nonisolated struct ScenePlain: Sendable {
    var view: String
    /// What the view is called. The main one has no name.
    var name: String?
    /// Whether it is another version than the newest, or one of an idea that is put away. Nothing can be changed there.
    var isFixed: Bool
    var isLook: Bool
    var version: String
    var files: [String: String]
    /// The files that are no text of a model, such as pictures, each with the name of its content.
    var others: [String: String]
    /// Those whose content cannot be read. The project's folder may have it still.
    var unread: Set<String>
    /// How the project says that its parts are made: see `bomPicks`.
    var picked: [String: PartWay]
    var start: String
    var overrides: [String: String]
    var items: [SceneItem]
    var canUndo: Bool
    var canRedo: Bool
}

/// How a scene came to be what it is.
nonisolated struct ScenePast: Sendable {
    var views: [SceneViewed] = []
    /// Of the view in front, the newest first.
    var steps: [SceneStep] = []
    /// Whether the version that the person looks at is one that this view has passed through.
    var canGoBack = false
}

/// One version of a model, to take a picture of.
nonisolated struct SceneStill: Sendable {
    /// `nil` while nothing in it has a shape.
    var scene: ModelScene?
    /// Why things are left out, the first thing in front.
    var missing: [String]
    /// What is still being built, when the time was over before all of it was there. Then there is no scene.
    var building: [String] = []
}

/// What is drawn now.
nonisolated struct SceneNews: Sendable {
    /// How many asks are in it.
    var asks: Int
    var scene: ModelScene?
    /// Why the model is not drawn as it is now.
    var failure: String?
    /// The things that show an older shape, or none, because the newest cannot be made.
    var older: Set<String>
    /// Nothing more is coming until somebody asks for something.
    var isSettled: Bool
}

/// Owns a project's scene and its copies on the GPU. Everything it is asked is done in turn and off the main thread,
/// because a change is on disk before it is answered. Models are built on a thread of their own, so no change waits for one.
actor SceneKeeper {
    private let queue = DispatchSerialQueue(label: "com.taucad.revzero.scene", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }
    private let jobs = DispatchQueue(label: "com.taucad.revzero.scene.jobs", qos: .userInitiated)
    /// For questions about models. They can take minutes, and nothing that is drawn waits for one. The core says whose turn it
    /// is inside a kernel.
    private let questions = {
        let queue = OperationQueue()
        queue.name = "com.taucad.revzero.scene.questions"
        queue.qualityOfService = .utility
        // Each keeps the triangles that it measures.
        queue.maxConcurrentOperationCount = 2
        return queue
    }()

    /// The viewer and the room draw what this one shows. A picture for an agent has a camera of its own.
    static let surface: UInt32 = 0
    /// The main one. Every other view has a name that was drawn at random.
    static let mainView = String(repeating: "0", count: 32)

    /// Only the newest is kept for whoever listens.
    nonisolated let news: AsyncStream<SceneNews>
    private let teller: AsyncStream<SceneNews>.Continuation
    let host: SceneHost
    private let device: any MTLDevice
    private var asks = 0
    private var isShown = false
    private var meshes: [UInt64: GPUMesh] = [:]
    private var pictures: [UInt64: GPUPicture] = [:]
    private var texts: [String: String] = [:]
    /// The last of the project's facts about its parts, by the name of their content, and what they say of how parts are made.
    private var picks: (file: String?, ways: [String: PartWay]) = (nil, [:])
    private var last: ModelScene?
    /// What the scene knows each agent by since it was opened, and the view that it may change, by its number.
    private var agents: [UInt32: (token: String, name: String, seat: String?)] = [:]
    private var cameras = SceneKeeper.surface
    /// The cameras that pictures are taken with.
    private var stills: Set<UInt32> = []
    /// Those who wait for what a camera reads to be built.
    private var waiting: [UInt32: CheckedContinuation<Void, Never>] = [:]
    /// Those who wait for a file. They look again after each job.
    private var exporting: [CheckedContinuation<Void, Never>] = []
    private var hasLeft = false
    /// How long the jobs of the model that is being made took so far.
    private var worked = Duration.zero
    /// The same for the last versions that anybody waited for, the oldest first.
    private var took: [(version: String, time: Duration)] = []
    /// The version that each camera for a picture reads.
    private var pictured: [UInt32: String] = [:]

    /// Reads the scene in a project's folder, or starts one from its plain files.
    @concurrent
    static func open(_ project: Project, files: [ProjectFile], in folder: URL, device: any MTLDevice) async throws -> SceneKeeper {
        try SceneKeeper(project, files: files, in: folder, device: device)
    }

    /// The main one of a project that nobody has open, or `nil` where not all of it has a shape or the task is cancelled.
    /// Only the project's document writes to its scene, so this reads a copy and throws it away.
    @concurrent
    static func model(of project: Project, files: [ProjectFile], store: ProjectStore, on device: any MTLDevice) async -> ModelScene? {
        let place = URL.temporaryDirectory.appending(path: "scene-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: place) }
        guard (try? await store.copyScene(of: project.id, to: place)) != nil, !Task.isCancelled,
              let keeper = try? SceneKeeper(project, files: files, in: place.appending(path: ProjectStore.scene, directoryHint: .isDirectory), device: device)
        else { return nil }
        let still = await withTaskCancellationHandler {
            if let version = await keeper.main()?.version { await keeper.still(of: version) } else { nil as SceneStill? }
        } onCancel: {
            keeper.stop()
            Task { await keeper.leave() }
        }
        guard !Task.isCancelled, let still, still.missing.isEmpty else { return nil }
        // What had to be made for it is there the next time.
        await keeper.save()
        return still.scene
    }

    private init(_ project: Project, files: [ProjectFile], in folder: URL, device: any MTLDevice) throws {
        var chance = SystemRandomNumberGenerator()
        host = try SceneHost.open(
            folder: folder.path(percentEncoded: false), geometry: EngineHost.folder()?.path(percentEncoded: false),
            cacheBytes: EngineHost.cacheBytes(besideScene: false), project: project.id.uuidString,
            seed: Data((0..<32).map { _ in UInt8.random(in: .min ... .max, using: &chance) }),
            plainFiles: SceneChange(
                files: files, start: project.start, values: project.overrides.map { SceneValue(name: $0.key, literal: $0.value) }, items: []
            )
        )
        host.setTitle(title: project.name)
        // Without it a project opens and is built all the same, and only takes no new parts.
        if let shelf = PartsCatalogue.shelf {
            do { try host.setLibrary(index: shelf.index, folder: shelf.folder) } catch { PartsCatalogue.log.error("Not read: \(error, privacy: .public)") }
        }
        self.device = device
        (news, teller) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(1))
    }

    deinit { teller.finish() }

    // MARK: - The model

    func ask(_ ask: SceneAsk, in view: String) throws -> SceneAnswer {
        // Also when it could not be kept: whoever waits for this one waits no longer.
        asks += 1
        defer { goOn() }
        return switch ask {
        case .change(let change): try host.change(view: view, change: change)
        case .write(let change, let version, let reads, let author, let tested):
            try host.propose(by: agent(for: author), view: view, version: version, read: reads, change: change, tested: tested)
        case .hold(let things): try host.hold(view: view, things: things)
        case .drag(let change): try host.drag(view: view, change: change)
        case .lift: try host.lift(view: view)
        case .undo(let version): try host.undo(view: view, at: version)
        case .redo(let version): try host.redo(view: view, at: version)
        case .propose(let proposal, let author): try land(proposal, in: view, by: author)
        case .restore(let version): try host.restore(by: nil, view: view, to: version, seen: nil)
        case .takeBack(let version, let seen, let author): try host.restore(by: agent(for: author), view: view, to: version, seen: seen)
        case .look(let version): try host.look(version: version)
        case .fork(let name, let version, let author): try host.fork(by: author.map(agent(for:)), view: view, name: name, at: version)
        case .show: try host.show(view: view)
        case .close(let author): try host.close(by: author.map(agent(for:)), view: view)
        case .adopt(let regardless, nil, let parts) where !parts.isEmpty: try host.adoptWith(view: view, regardless: regardless, choices: parts)
        case .adopt(let regardless, let author, _): try host.adopt(by: author.map(agent(for:)), view: view, regardless: regardless)
        }
    }

    private func agent(for author: SceneAuthor) throws -> SceneAgent {
        SceneAgent(agent: try admitted(author.number, named: author.name), request: SceneAuthor.token(of: author.request))
    }

    private func admitted(_ number: UInt32, named name: String) throws -> String {
        // One that goes by another name now is written down by that from here on.
        if let there = agents[number], there.name == name { return there.token }
        let token = try host.admit(name: name)
        let seat = agents[number]?.seat
        if let old = agents[number] { _ = try host.dismiss(agent: old.token) }
        agents[number] = (token, name, seat)
        if number == 0 {
            // The assistant also starts ideas, uses them and puts them away, the person's too, when it is asked to.
            for right in [SceneRight.write, .fork, .close] { _ = try host.grant(agent: token, right: right, view: nil) }
        } else if let seat {
            _ = try host.grant(agent: token, right: .write, view: seat)
        }
        return token
    }

    /// From now on an agent may change this view and no other, or none at all with `nil`. The scene reads this at the moment
    /// it decides, so what an agent asked for before it was stopped does not land afterwards.
    func seat(_ number: UInt32, named name: String, in view: String?) throws {
        guard number != 0, view != nil || agents[number] != nil else { return }
        let token = try admitted(number, named: name)
        guard agents[number]?.seat != view else { return }
        _ = try host.revoke(agent: token, right: .write, view: nil)
        if let view { _ = try host.grant(agent: token, right: .write, view: view) }
        agents[number]?.seat = view
    }

    /// Its first thing goes by the project's name.
    func call(_ name: String) { host.setTitle(title: name) }

    /// The steps are those of `view`, or of the one in front.
    func past(of view: String? = nil) -> ScenePast { ScenePast(views: host.views(), steps: host.steps(view: view ?? host.page().view), canGoBack: host.canGoBack()) }

    /// The view in which the work of this one goes on: itself while it is open, and otherwise the nearest that is.
    func goesOn(in view: String) -> String { host.goesOnIn(view: view) }

    /// Those of these versions that it does not have.
    func missing(_ versions: Set<String>) -> [String] { host.missing(versions: Array(versions)) }

    /// What can be changed in one thing of a version, or of what is on the screen.
    func controls(of version: String? = nil, item: String) -> [Parameter] { host.controlsOfItem(item: item, version: version) ?? [] }

    /// What takes the first thing out of a version, so that the project starts with the one listed after it.
    func withoutFirst(_ version: String, of items: [SceneItem]) -> SceneChange? {
        items.dropFirst().first.flatMap { host.withoutFirst(version: version, next: $0.item) }
    }

    /// The model as it is on the screen.
    func plain() -> ScenePlain { plain(host.page()) }

    /// A view as it is recorded, without what the person's hand holds. That is what agents are shown.
    func recorded(_ view: String) -> ScenePlain? { host.pageIn(view: view).map(plain) }

    /// The main one as it is recorded, whatever is on the screen.
    func main() -> ScenePlain? { recorded(Self.mainView) }

    /// What can be changed in the project's own model in a version, or `nil` when its text cannot be read.
    func controls(of version: String) -> [Parameter]? { host.controlsAt(version: version) }

    /// What the project's own model says of itself in a version.
    func facts(of version: String) -> ModelFacts { host.factsAt(version: version) }

    /// One that nobody waits for any more is not begun.
    private func asked<Answer: Sendable>(_ work: @escaping @Sendable (SceneHost) throws -> Answer) async throws -> Answer {
        let isWanted = OSAllocatedUnfairLock(initialState: true)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                questions.addOperation { [host] in
                    continuation.resume(with: Result {
                        guard isWanted.withLock({ $0 }) else { throw CancellationError() }
                        return try work(host)
                    })
                }
            }
        } onCancel: {
            isWanted.withLock { $0 = false }
        }
    }

    /// Measure the project's own model in a version, with other values in place of its own, and judge it for how its parts are
    /// made. It waits for no job.
    func measure(_ version: String, with values: [ParameterOverride], expected: Expectation?, for ways: Ways?, joined: Bool) async throws -> Inspection {
        let laid = values.map { SceneValue(name: $0.name, literal: $0.literal) }
        let measured: Inspection? = try await asked { host in try host.inspectAt(version: version, values: laid, expected: expected, ways: ways, joined: joined) }
        guard let measured else { throw EngineError.Geometry(reason: "This version is gone.") }
        return measured
    }

    /// Prove or refuse what is said about the project's own model in a version. It waits for no job.
    func check(_ version: String, _ claims: [Claim], everywhere: Bool) async throws -> [CheckedClaim] {
        let checked: [CheckedClaim]? = try await asked { host in try host.checkClaimsAt(version: version, claims: claims, everywhere: everywhere) }
        guard let checked else { throw EngineError.Geometry(reason: "This version is gone.") }
        return checked
    }

    /// What a question says of the model in a file of a version, which changes nothing. It waits for no job.
    func answer(to question: String, about file: String?, in version: String) async throws -> String {
        let answer: String? = try await asked { host in try host.askAt(version: version, about: file, text: question) }
        guard let answer else { throw EngineError.Geometry(reason: "This version is gone.") }
        return answer
    }

    /// What the project's own model weighs in a version. `nil` when it does not build. It waits for no job.
    func weigh(_ version: String, for ways: Ways) async -> Weighing? {
        (try? await asked { host in try host.weighAt(version: version, ways: ways) }) ?? nil
    }

    /// What there is to buy and to make for all of a version, from what and by whom. It measures every piece. `nil` when it was
    /// stopped or the version is gone.
    func bill(_ version: String, designedFor design: Design) async -> BomList? {
        (try? await asked { host in try host.bomAt(version: version, design: design) }) ?? nil
    }

    /// What the project's file of facts about its parts is to hold when these are said of a version. Nothing is changed by it.
    func say(_ edits: [BomEdit], of version: String, designedFor design: Design) async -> BomSaid? {
        (try? await asked { host in try host.bomSay(version: version, design: design, edits: edits) }) ?? nil
    }

    /// What is still said of parts that `before` has and `after` has no more. `nil` while some of `after` cannot be read.
    func lost(from before: String, to after: String) async -> [String]? {
        (try? await asked { host in try host.bomLost(before: before, after: after) }) ?? nil
    }

    /// The project's own model in a version, made by a second kernel too. It throws when it does not build, or is of no kind that two
    /// kernels make.
    func secondOpinion(_ version: String) async throws -> SecondOpinion? {
        try await asked { host in try host.secondOpinionAt(version: version) }
    }

    /// The model to write into the project's plain files. When that is done, say so with `copied`.
    func copy() throws -> ScenePlain { plain(try host.copy()) }

    /// The scene as USD files, for other programs. Empty for one model that is as its file says.
    func liveLayer(_ version: String) throws -> [ProjectFile] { try host.liveLayer(version: version) }

    func copied(_ version: String) throws { try host.copied(version: version) }

    /// What a trial of a page starts from. `names` are what its things are called.
    func trial(of page: ScenePlain, names: [String]) -> TrialModel {
        var files = page.files.map { ProjectFile(path: $0.key, bytes: Data($0.value.utf8)) }
        for (path, name) in page.others { files.append(ProjectFile(path: path, bytes: content(name))) }
        let things = zip(page.items, names).map { item, name in
            let values = item.values.map { ParameterOverride(name: $0.name, literal: $0.literal) }.sorted { $0.name < $1.name }
            return TrialThing(item: item.item, name: name, model: item.model, values: values, place: item.place)
        }
        return TrialModel(files: files, things: things)
    }

    func content(_ name: String) -> Data? { host.content(content: name) }

    /// The questions about the model among `others`, by path. They are no text of it, so `ScenePlain.files` does not have them.
    func studies(in others: [String: String]) -> [String: String] {
        others.reduce(into: [:]) { studies, other in
            guard ProjectStudy.isStudy(other.key) else { return }
            studies[other.key] = content(other.value).map { String(decoding: $0, as: UTF8.self) }
        }
    }

    /// Whether some of the project's history could not be read when it was opened.
    func hasLost() -> Bool { host.hasLost() }

    private func plain(_ page: ScenePage) -> ScenePlain {
        var texts: [String: String] = [:], files: [String: String] = [:], others: [String: String] = [:], unread: Set<String> = []
        for file in page.files {
            guard Self.isText(file.path, startingIn: page.start) else {
                others[file.path] = file.content
                continue
            }
            let text = self.texts[file.content] ?? host.content(content: file.content).flatMap { String(data: $0, encoding: .utf8) }
            texts[file.content] = text
            files[file.path] = text
            if text == nil { unread.insert(file.path) }
        }
        self.texts = texts
        let facts = others[PartFacts.file]
        if facts != picks.file { picks = (facts, bomPicks(file: facts.flatMap { host.content(content: $0) })) }
        let viewed = host.views().first { $0.view == page.view }
        return ScenePlain(
            view: page.view, name: viewed?.name, isFixed: page.isLook || viewed?.end != nil, isLook: page.isLook, version: page.version,
            files: files, others: others, unread: unread, picked: picks.ways, start: page.start, overrides: Dictionary(page.values.map { ($0.name, $0.literal) }) { first, _ in first },
            items: Self.sorted(page.items), canUndo: page.canUndo, canRedo: page.canRedo
        )
    }

    /// Whether a file is the text of a model. Anything else is for the engine to read.
    nonisolated static func isText(_ path: String, startingIn start: String) -> Bool { modelPath(path: path) == path || path == start }

    /// The first is the project's own model. The others come in no order that says anything, so they go by their names.
    private static func sorted(_ items: [SceneItem]) -> [SceneItem] {
        func name(_ item: SceneItem) -> String { item.name ?? item.model }
        return items.prefix(1) + items.dropFirst().sorted { one, other in
            let order = name(one).localizedStandardCompare(name(other))
            return order == .orderedSame ? one.item < other.item : order == .orderedAscending
        }
    }

    // MARK: - Trying

    /// Build the newest version of a view with a change laid over it, where nobody sees it. The scene takes an agent's change
    /// only with this. What was built stays in the store, so the change is there at once when it lands. `drop` it afterwards.
    func test(_ change: SceneChange, in view: String) async -> SceneTest {
        guard let version = host.pageIn(view: view)?.version, let after = await seen(version, with: change) else { return SceneTest(after: nil, before: nil) }
        return SceneTest(after: after, before: await seenBefore(after, version))
    }

    func drop(_ test: SceneTest) { for camera in [test.after, test.before].compactMap(\.self) { drop(camera) } }

    /// A camera on a version with something laid over it, once everything it reads has its shape or none.
    private func seen(_ version: String, with change: SceneChange) async -> UInt32? {
        cameras += 1
        let camera = cameras
        guard !hasLeft, host.openCamera(name: camera, version: version, laid: change) else { return nil }
        goOn()
        if host.landmarks(name: camera) == nil { await withCheckedContinuation { waiting[camera] = $0 } }
        return camera
    }

    /// One on the same version as it is, where something the other reads has no shape. It may have had none before.
    private func seenBefore(_ camera: UInt32, _ version: String) async -> UInt32? {
        guard host.landmarks(name: camera)?.allSatisfy({ $0.trouble == nil && $0.solid != nil }) == false else { return nil }
        return await seen(version, with: SceneChange(files: [], start: nil, values: [], items: []))
    }

    // MARK: - Parts of the catalogue

    /// As it is on the screen, or as it opened.
    func parts() -> PartsState { PartsState(troubles: host.partTroubles(name: Self.surface), offers: host.partOffers()) }

    /// Work a wish out and build it, before anybody sees it. The person's own changes land without a trial, but this one was
    /// made by somebody else. What is ready has to be asked for with `SceneAsk.propose`.
    func plan(_ wish: PartsWish, in view: String) async -> PartsPlan {
        await plan(in: view) { host.partsChangeAt(version: $0, wish: wish, with: $1) }
    }

    /// The same for a part of another project that is here already and is taken as it is there now.
    func plan(_ theirs: PartsBringing, in view: String) async -> PartsPlan {
        await plan(in: view) { host.bringChangeBy(version: $0, source: theirs.source, parts: [theirs.part], way: theirs.way, with: $1) }
    }

    private func plan(in view: String, by work: (String, SceneChange) -> PartsPlanned?) async -> PartsPlan {
        let nothing = SceneChange(files: [], start: nil, values: [], items: [])
        guard let page = host.pageIn(view: view), let planned = work(page.version, nothing) else {
            return .refused("That could not be done. Try again.")
        }
        switch planned {
        case .refused(let refusal): return .refused(host.partRefusalSaid(refusal: refusal))
        case .change(let change, let read):
            let tested = await test(change, in: view)
            if let words = host.partChangeBreaks(view: view, change: change, tested: tested) {
                drop(tested)
                return .refused(words)
            }
            return .ready(SceneProposal(tested: tested, version: page.version, read: read, change: change, item: "", former: [], size: [], wrong: [], unseen: []))
        }
    }

    /// What another project has for this one.
    func goods(of source: PartsSource, in view: String) -> PartsGoods? { host.pageIn(view: view).map { host.partsGoods(version: $0.version, source: source) } }

    /// What stands in the way of taking a part from there, or nothing.
    func clash(_ theirs: PartsBringing, in view: String) -> PartsClash? {
        host.pageIn(view: view).flatMap { host.partsClash(version: $0.version, source: theirs.source, parts: [theirs.part], way: theirs.way, isNear: theirs.isNear) }
    }

    /// What the person has to choose before an idea can be used: parts that both changed.
    func partQuestions(in view: String) -> [PartsAsked] { said(host.partQuestions(view: view)) }

    /// The same of another device's version, in words.
    func said(_ questions: [PartsQuestion]) -> [PartsAsked] { questions.isEmpty ? [] : host.partQuestionsAsked(questions: questions) }

    // MARK: - Placing

    /// Build a thing where nobody sees it, and find where it can stand. What is found has to be asked
    /// for with `SceneAsk.propose`: until then its shape is kept.
    func find(_ placing: ScenePlacing, in view: String) async -> SceneSearch {
        guard let page = host.pageIn(view: view) else { return .impossible }
        var change = SceneChange(files: [], start: nil, values: [], items: [])
        let item: String, former: [SceneTrait]
        // What a part was taken from.
        var held: [SceneThing] = []
        switch placing.thing {
        case .there(let there):
            item = there
            former = [.place(rows: page.items.first { $0.item == there }?.place)]
        case .part(let name, let part, let values, let theirs):
            item = host.newItem()
            former = [.there(is: false)]
            let traits: [SceneTrait] = [.there(is: true), .model(path: partsPlace(part: part)), .name(name: name)]
            change.items = (traits + values.map { .value(value: SceneValue(name: $0.name, literal: $0.literal)) }).map { SceneItemChange(item: item, change: $0) }
            let planned = if let theirs {
                host.bringChangeBy(version: page.version, source: theirs.source, parts: [part], way: theirs.way, with: change)
            } else {
                host.partsChangeAt(version: page.version, wish: .take(parts: [part]), with: change)
            }
            switch planned {
            case .change(let whole, let read): (change, held) = (whole, read)
            case .refused(let refusal): return .refused(host.partRefusalSaid(refusal: refusal))
            case nil: return .impossible
            }
        case .new(let name, let path, let files, let traits):
            item = host.newItem()
            former = [.there(is: false)]
            let (texts, others) = (plain(page).files, Set(page.files.map(\.path)))
            for file in files {
                if let there = texts[file.path], let bytes = file.bytes, there == String(data: bytes, encoding: .utf8) { continue }
                // Only the core writes in the copies of parts, and it has worked out what they come to.
                guard !others.contains(file.path) || isPartsCopy(path: file.path) else { return .taken }
                change.files.append(file)
            }
            change.items = [
                SceneItemChange(item: item, change: .there(is: true)), SceneItemChange(item: item, change: .model(path: path)),
                SceneItemChange(item: item, change: .name(name: name)),
            ] + traits.map { SceneItemChange(item: item, change: $0) }
        }
        guard let camera = await seen(page.version, with: change) else { return .impossible }
        let spot = host.spot(name: camera, item: item, beside: placing.beside, side: placing.side, gap: placing.gap)
        guard case .here(let rows, let read, let unseen) = spot else {
            drop(camera)
            return .nowhere(spot)
        }
        change.items.append(SceneItemChange(item: item, change: .place(rows: rows)))
        let landmark = host.landmarks(name: camera)?.first { $0.item == item }
        let size = landmark?.solid.map { zip($0.min, $0.max).map { $1 - $0 } } ?? []
        let tested = SceneTest(after: camera, before: await seenBefore(camera, page.version))
        return .found(
            SceneProposal(tested: tested, version: page.version, read: read + held, change: change, item: item, former: former, size: size, wrong: landmark?.wrong ?? [], unseen: unseen)
        )
    }

    /// Its shape is in the store until this is answered, so the thing is there at once in its place.
    private func land(_ proposal: SceneProposal, in view: String, by author: SceneAuthor?) throws -> SceneAnswer {
        defer { for camera in [proposal.tested.after, proposal.tested.before].compactMap(\.self) { host.closeCamera(name: camera) } }
        return try host.propose(
            by: author.map(agent(for:)), view: view, version: proposal.version, read: proposal.read, change: proposal.change, tested: proposal.tested
        )
    }

    /// Nobody wants it any more.
    func drop(_ proposal: SceneProposal) { drop(proposal.tested) }

    private func drop(_ camera: UInt32) {
        stills.remove(camera)
        pictured[camera] = nil
        host.closeCamera(name: camera)
        goOn()
    }

    /// Whoever waits for a camera whose shapes are all there.
    private func wake() {
        for camera in waiting.keys.filter(isReady) { waiting.removeValue(forKey: camera)?.resume() }
        for continuation in exporting { continuation.resume() }
        exporting = []
    }

    private func isReady(_ camera: UInt32) -> Bool {
        stills.contains(camera) ? host.draw(name: camera).settled : host.landmarks(name: camera) != nil
    }

    // MARK: - Pictures

    /// One version as it is recorded, whatever happens to the scene meanwhile. `nil` when there is no such version. What was
    /// built when the time is over stays, so the next one goes on from there.
    func still(of version: String, within limit: Duration? = nil) async -> SceneStill? {
        cameras += 1
        let camera = cameras
        guard !hasLeft, host.openPicture(name: camera, version: version) else { return nil }
        stills.insert(camera)
        pictured[camera] = version
        defer { drop(camera) }
        goOn()
        if !isReady(camera) {
            let patience = limit.map { limit in
                Task { [weak self] in
                    do { try await Task.sleep(for: limit) } catch { return }
                    await self?.giveUp(camera)
                }
            }
            await withCheckedContinuation { waiting[camera] = $0 }
            patience?.cancel()
        }
        let drawing = fitted(camera)
        guard drawing.now.settled else { return hasLeft || limit == nil ? nil : SceneStill(missing: [], building: drawing.now.building) }
        let scene = drawing.now.build.map { build in
            var build = build
            build.milliseconds = (took.last { $0.version == version }?.time ?? .zero) / .milliseconds(1)
            return ModelScene(build: build, meshes: meshes.filter { drawing.keys.contains($0.key) }, pictures: finishes(of: build))
        }
        return SceneStill(scene: scene, missing: drawing.now.troubles)
    }

    /// Whoever waits for this camera has waited long enough.
    private func giveUp(_ camera: UInt32) { waiting.removeValue(forKey: camera)?.resume() }

    /// Everything on the screen as one file. It is an error when any of it would be missing.
    func export(_ format: ExportFormat) async throws -> Data {
        let name = host.export(format: format)
        goOn()
        while !hasLeft {
            if let file = try host.takeExport(name: name) { return file }
            await withCheckedContinuation { exporting.append($0) }
        }
        throw CancellationError()
    }

    // MARK: - Drawing

    /// Begin to draw the model, and keep doing so.
    func show() {
        guard !isShown else { return }
        isShown = true
        host.openSurface(name: Self.surface)
        goOn()
    }

    private func goOn() {
        startJob()
        wake()
        guard isShown else { return }
        tell()
        // Going back to an older shape, or letting go of one, can begin work.
        startJob()
    }

    private func startJob() {
        guard let job = host.nextJob() else { return }
        jobs.async { [weak self] in
            let took = ContinuousClock().measure { job.run() }
            Task { await self?.finished(job, in: took) }
        }
    }

    private func finished(_ job: SceneJob, in time: Duration) {
        worked += time
        // It may have been for any of those that wait.
        for version in Set(pictured.values).union(isShown ? [host.page().version] : []) { count(time, for: version) }
        host.finish(job: job)
        goOn()
    }

    private func count(_ time: Duration, for version: String) {
        if let place = took.lastIndex(where: { $0.version == version }) { took[place].time += time } else { took = took.suffix(31) + [(version, time)] }
    }

    private func tell() {
        let drawing = fitted(Self.surface)
        let now = drawing.now
        if let build = now.build {
            pictures = finishes(of: build)
            if last.map({ !Self.looksSame($0.build, build) }) ?? true {
                var next = ModelScene(build: build, meshes: meshes.filter { drawing.keys.contains($0.key) }, pictures: pictures)
                next.build.milliseconds = worked / .milliseconds(1)
                next.poses = host.poses(name: Self.surface)
                next.handover = Handover(last.map { Arrival(of: next, after: $0, device: device) })
                last = next
            }
        } else if let shown = last, !shown.build.instances.isEmpty {
            // The last thing that had a shape was taken away.
            last = ModelScene(build: .nothing, meshes: [:], pictures: [:])
        }
        // A picture holds what it draws by itself, so an older one never misses a mesh that goes.
        host.shows(name: Self.surface, turn: now.turn)
        if now.settled { worked = .zero }
        teller.yield(SceneNews(asks: asks, scene: last, failure: now.troubles.first, older: Set(now.older), isSettled: now.settled))
    }

    /// A picture that cannot be read leaves the part in its plain colour.
    private func finishes(of build: Build) -> [UInt64: GPUPicture] {
        build.pictures.reduce(into: [:]) { kept, picture in
            kept[picture.key] = pictures[picture.key] ?? host.picture(path: picture.path).flatMap { GPUPicture($0, device: device) }
        }
    }

    /// What to draw. Each time there is no room, the surface goes back to a smaller or an older shape, or to none.
    private func fitted(_ surface: UInt32) -> (now: SceneDrawing, keys: Set<UInt64>) {
        while true {
            let drawing = fetched(surface)
            if drawing.refused.isEmpty { return (drawing.now, drawing.keys) }
            host.didNotFit(meshes: drawing.refused)
        }
    }

    /// What to draw, with every mesh of it that the GPU has room for.
    private func fetched(_ surface: UInt32) -> (now: SceneDrawing, keys: Set<UInt64>, refused: [UInt64]) {
        let now = host.draw(name: surface)
        for key in host.takeGone() { meshes[key] = nil }
        let keys = Set((now.build?.instances ?? []).map(\.meshKey))
        var refused: [UInt64] = []
        for key in keys where meshes[key] == nil {
            guard let mesh = host.takeMesh(key: key) else { continue }
            meshes[key] = GPUMesh(mesh, device: device)
            if meshes[key] == nil { refused.append(key) }
        }
        return (now, keys, refused)
    }

    /// How a model was made says nothing about how it looks.
    private static func looksSame(_ one: Build, _ other: Build) -> Bool {
        var other = other
        (other.milliseconds, other.rebuiltParts, other.reusedParts) = (one.milliseconds, one.rebuiltParts, one.reusedParts)
        return one == other
    }

    // MARK: - Keeping

    /// Put finished geometry on disk, a piece at a time, so a change never waits for more than one.
    func save() async {
        while !Task.isCancelled, host.saveNext() { await Task.yield() }
    }

    /// Delete the geometry used longest ago once there is more than the disk can spare.
    func tidy() {
        guard let free = EngineHost.free else { return }
        host.tidy(free: free)
    }

    /// Give back everything except what is on screen.
    func releaseMemory() { host.saveMemory() }

    /// End the running job and refuse later ones. It does not wait its turn.
    nonisolated func stop() { host.stop() }

    /// Nobody listens any more.
    func leave() {
        hasLeft = true
        teller.finish()
        for continuation in waiting.values { continuation.resume() }
        for continuation in exporting { continuation.resume() }
        (waiting, exporting) = ([:], [])
    }
}

/// One view of a project's scene as it is recorded, for the agents that work in it.
///
/// The screen can show another view meanwhile, or an earlier version, and what the person's hand holds is not in it. There
/// is one page for each view that an agent works in, and `ModelDocument` turns it with every landing, in their order.
final class ModelPage {
    /// What it says at one moment. An agent goes by one of these from what it is told to what it writes.
    struct Reading: ModelInWords {
        fileprivate(set) var project: Project
        fileprivate(set) var files: [String: String]
        fileprivate(set) var parameters: [Parameter]
        /// Missing in `now`, which waits for nobody.
        fileprivate(set) var facts = ModelFacts(worked: [], rules: [], limits: [])
        fileprivate(set) var plain: ScenePlain
        fileprivate(set) var landings: Landings
        /// Both are missing as long as nobody has waited for it: see `built`.
        fileprivate(set) var build: Build?
        fileprivate(set) var failure: String?

        var items: [SceneItem] { plain.items }
        /// How many parts are drawn.
        var partCount: UInt32 { UInt32(clamping: build?.instances.count ?? 0) }
        /// Counts the landings in this view.
        var revision: UInt64 { landings.revision }
        /// Which of them last changed each file, by its path, and each value, by its name after a `=`.
        var versions: [String: UInt64] { landings.versions }
        var view: String { plain.view }
        var version: String { plain.version }
        var idea: String? { plain.name }
        var showsOlder: Bool { false }
        var snapshot: ModelDocument.Snapshot { .init(files: files, start: project.start, overrides: project.overrides) }

        /// What makes it into this, or `nil` when it is this already. What is left out stays as it is.
        func change(files: [String: String]? = nil, start: String? = nil, overrides: [String: String]? = nil) -> SceneChange? {
            let next = ModelDocument.Snapshot(files: files ?? self.files, start: start ?? project.start, overrides: overrides ?? project.overrides)
            guard next.files != self.files || next.start != project.start || next.overrides != project.overrides else { return nil }
            return ModelDocument.change(from: snapshot, to: next)
        }

        /// What takes a change of files, values and things back.
        func inverse(of change: SceneChange) -> SceneChange {
            changeUndone(change: change, before: SceneBefore(files: files, start: project.start, values: project.overrides, items: items))
        }

        /// The files there are that would be others, or gone.
        func changed(by files: [String: String]) -> [String] { self.files.keys.filter { files[$0] != self.files[$0] }.sorted() }

        /// Whether files, or values, can be written by somebody who read what `seen` says: nobody has changed any of them since.
        func takes(_ files: [String: String], seen: [String: UInt64]) -> Bool {
            takes(Set(files.keys).union(self.files.keys).filter { files[$0] != self.files[$0] }, seen: seen)
        }

        func takes(_ names: some Sequence<String>, seen: [String: UInt64]) -> Bool {
            landingsTake(landings: landings, names: Array(names), seen: seen)
        }

        /// The same with other files, which are nobody's but the one's who has them as a draft.
        func with(_ files: [String: String], startingIn start: String) -> Reading {
            var reading = self
            (reading.files, reading.project.start) = (files, start)
            return reading
        }

        /// The files with other text for a model that is one file, which may change the language it is in.
        func replaced(by source: String, startingIn start: String) -> (files: [String: String], start: String) {
            var files = files
            files[project.start] = nil
            files[start] = source
            return (files, start)
        }
    }

    let view: String
    let stage: SceneKeeper
    private weak var document: ModelDocument?
    /// As it was called last, for whoever still reads when the project was closed.
    private var project: Project
    var id: UUID { project.id }
    private var plain: ScenePlain
    private var parameters: [Parameter]
    private var landings: Landings
    /// What became of the last version that somebody waited for.
    private var made: (version: String, build: Build?, failure: String?)?

    init(_ plain: ScenePlain, _ parameters: [Parameter], of document: ModelDocument, on stage: SceneKeeper) {
        (view, self.plain, self.parameters, self.document, self.stage) = (plain.view, plain, parameters, document, stage)
        project = document.project
        landings = landingsFrom(version: plain.version, names: Array(plain.files.keys) + plain.overrides.keys.map { "=\($0)" })
    }

    var version: String { plain.version }
    var revision: UInt64 { landings.revision }

    // MARK: - Reading

    /// What it says now, with the model as far as somebody has waited for it.
    var now: Reading {
        if let document { project = document.project }
        var project = project
        (project.start, project.overrides) = (plain.start, plain.overrides)
        let files = plain.files.merging([plain.start: ""]) { text, _ in text }
        let made = made?.version == plain.version ? made : nil
        return Reading(
            project: project, files: files, parameters: parameters, plain: plain, landings: landings,
            build: made == nil ? document?.finished(plain.version) : made?.build, failure: made?.failure
        )
    }

    /// The same once everything that was asked for before is in it.
    func read() async -> Reading {
        await document?.answered()
        var reading = now
        reading.facts = await stage.facts(of: reading.version)
        return reading
    }

    /// The same once its shapes are there, or it is known why one is not. What the person does meanwhile holds nothing up.
    func built() async -> Reading {
        var reading = await read()
        guard !reading.isEmpty, reading.build == nil, reading.failure == nil else { return reading }
        let still = await stage.still(of: reading.version)
        reading.build = still?.scene?.build
        reading.failure = still == nil ? "The model could not be finished. Try again." : still?.missing.first
        if still != nil { made = (reading.version, reading.build, reading.failure) }
        return reading
    }

    /// How long an agent waits for the shapes of a picture. A hard model takes minutes, and it can do something else then.
    static let patience = Duration.seconds(60)

    /// The version that it has now, to take a picture of.
    func still() async -> (still: SceneStill, version: String)? {
        let now = await read()
        return await still(of: now).map { ($0, now.version) }
    }

    func still(of reading: Reading) async -> SceneStill? { await stage.still(of: reading.version, within: Self.patience) }

    /// What a trial of a version starts from.
    func tried(_ reading: Reading) async -> TrialModel { await stage.trial(of: reading.plain, names: reading.items.map(reading.title)) }

    /// Measure a version, with other values in place of its own, which nobody else sees. Only the questions about
    /// making it, as `ways` says, need all parts joined, which takes long: see `needsJoinedCheck`.
    func measure(_ reading: Reading, with values: [ParameterOverride] = [], expected: Expectation? = nil, for ways: Ways? = nil, joined: Bool = false) async throws -> Inspection {
        try await stage.measure(reading.version, with: values, expected: expected, for: ways, joined: joined)
    }

    /// Prove or refuse what is said about a version. With `everywhere`, for every position of its sliders.
    func check(_ reading: Reading, _ claims: [Claim], everywhere: Bool) async throws -> [CheckedClaim] {
        try await stage.check(reading.version, claims, everywhere: everywhere)
    }

    /// What there is to buy and to make for a version.
    func bill(_ reading: Reading, designedFor design: Design) async -> BomList? { await stage.bill(reading.version, designedFor: design) }

    /// What is to be written when these are said of the parts of a version.
    func say(_ edits: [BomEdit], of reading: Reading, designedFor design: Design) async -> BomSaid? { await stage.say(edits, of: reading.version, designedFor: design) }

    /// What is still said of parts that an earlier version has and this one has no more.
    /// `nil` while nobody can say.
    func lost(since before: String, in reading: Reading) async -> [String]? {
        reading.plain.others[PartFacts.file] == nil ? [] : await stage.lost(from: before, to: reading.version)
    }

    /// What each part of a version weighs, made as `ways` says.
    func weigh(_ reading: Reading, for ways: Ways) async -> Weighing? { reading.isEmpty ? nil : await stage.weigh(reading.version, for: ways) }

    /// A version made by a second kernel too, to compare the volumes.
    func secondOpinion(_ reading: Reading) async throws -> SecondOpinion? { try await stage.secondOpinion(reading.version) }

    /// What can be changed in one thing of a version that is not the first.
    func controls(of item: SceneItem, in reading: Reading) async -> [Parameter] { await stage.controls(of: reading.version, item: item.item) }

    /// What takes the first thing out of a version, when there is another.
    func withoutFirst(_ reading: Reading) async -> SceneChange? { await stage.withoutFirst(reading.version, of: reading.items) }

    /// Which landing made a version, if it is one of the last.
    func revision(of version: String) -> UInt64? { landingOf(landings: landings, version: version) }

    // MARK: - Changing

    /// Ask for something in this view: see `ModelDocument.askForAgent`.
    func ask(_ ask: SceneAsk, while isWanted: () -> Bool = { true }) async -> SceneAnswer? { await document?.askForAgent(ask, in: view, while: isWanted) }

    /// An agent's change, which was worked out from a reading. It is built first, where nobody sees it, and lands only when
    /// nothing that has a shape loses it.
    func write(_ change: SceneChange, at version: String, reads: [SceneThing] = [], by author: SceneAuthor?, while isWanted: () -> Bool = { true }) async -> SceneAnswer? {
        let author = author ?? SceneAuthor(name: SceneAuthor.assistant, request: UUID())
        // Something can land while it is built. Its shapes are kept, so to try it again costs little.
        for _ in 0..<Self.tries {
            await document?.answered()
            guard document != nil, isWanted() else { return nil }
            let tested = await stage.test(change, in: view)
            let answer = await ask(.write(change, at: version, reads: reads, by: author, tested: tested), while: isWanted)
            await stage.drop(tested)
            guard case .untested = answer else { return answer }
        }
        return .untested
    }

    private static let tries = 4

    /// The questions that a version keeps about its model, by path.
    func studies(in reading: Reading) async -> [String: String] { await stage.studies(in: reading.plain.others) }

    /// What a question says of the model as it was read. `file` is the one it is about, or `nil` for where the model starts.
    func answer(to question: String, about file: String?, of reading: Reading) async throws -> String {
        try await stage.answer(to: question, about: file, in: reading.version)
    }

    /// What makes these files, which are no text of a model, again what they were in a version, or takes them away.
    func before(_ paths: [String], in reading: Reading) async -> SceneChange {
        var files: [ProjectFile] = []
        for path in paths {
            var bytes: Data?
            if let name = reading.plain.others[path] { bytes = await stage.content(name) }
            files.append(ProjectFile(path: path, bytes: bytes))
        }
        return SceneChange(files: files, start: nil, values: [], items: [])
    }

    /// Something was asked for that may have changed this view or ended it. Only the document calls it, after each answer
    /// and before the next, so that every landing is counted by itself.
    func turn() async {
        guard let next = await stage.recorded(view), next.version != plain.version || next.isFixed != plain.isFixed else { return }
        guard next.version != plain.version else { return plain = next }
        func snapshot(_ plain: ScenePlain) -> ModelDocument.Snapshot { .init(files: plain.files, start: plain.start, overrides: plain.overrides) }
        let things = ModelDocument.differences(snapshot(next), snapshot(plain))
        let isOther = !things.files.isEmpty || next.start != plain.start || !Set(things.values).isDisjoint(with: parameters.filter(\.isVariant).map(\.name))
        // Text that cannot be read leaves the last controls that could be.
        let controls = isOther ? await stage.controls(of: next.version) : nil
        landings = landingsAfter(landings: landings, version: next.version, names: things.files + things.values.map { "=\($0)" })
        plain = next
        parameters = controls ?? parameters
    }

    /// Whether it belongs to a project that is open.
    func isOf(_ document: ModelDocument) -> Bool { self.document === document }
}

extension ModelDocument {
    /// What one agent among several changed at once, so that it can take back this and nothing else.
    struct OwnChange {
        private weak var page: ModelPage?
        let view: String
        /// The version it landed as. It is taken back while everything it wrote is as it was there.
        let version: String
        let inverse: SceneChange

        init(on page: ModelPage, at version: String, undoneBy inverse: SceneChange) {
            (self.page, view, self.version, self.inverse) = (page, page.view, version, inverse)
        }

        /// Whether it was made since this document was opened.
        func isOf(_ document: ModelDocument) -> Bool { page?.isOf(document) == true }
        /// The files and values it wrote, as `versions` names them.
        var names: [String] { inverse.files.map(\.path) + inverse.values.map { "=\($0.name)" } }
    }
}

nonisolated extension SceneChange {
    /// Things to say of one item, and nothing else.
    static func of(_ item: String, _ traits: [SceneTrait]) -> SceneChange {
        SceneChange(files: [], start: nil, values: [], items: traits.map { SceneItemChange(item: item, change: $0) })
    }
}

private extension Build {
    nonisolated static let nothing = Build(
        instances: [], parts: [], handles: [], pictures: [], bounds: nil, triangleCount: 0, warnings: [], degradations: [], echoes: [], circuits: [],
        rebuiltParts: 0, reusedParts: 0, plannedFiles: 0, readFiles: [], milliseconds: 0
    )
}
