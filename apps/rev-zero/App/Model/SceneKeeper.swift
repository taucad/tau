import Foundation
import Metal
import RevZeroCore

/// Something that is done to a project's scene.
nonisolated enum SceneAsk: Sendable {
    case change(SceneChange)
    /// The finger comes down on these, moves them, and lifts.
    case hold([SceneThing]), drag(SceneChange), lift
    case undo, redo
    case propose(SceneProposal)
}

/// Something that an agent wants to stand beside another thing.
nonisolated struct ScenePlacing: Sendable {
    enum Thing: Sendable {
        /// Without a text the file is in the project already.
        case new(name: String, path: String, text: String?)
        case there(item: String)
    }

    var thing: Thing
    var beside: String
    var side: SceneSide
    /// Between their boxes, in millimetres.
    var gap: Double
}

/// A change that was measured and has not landed, with what it was worked out from.
nonisolated struct SceneProposal: Sendable {
    fileprivate var camera: UInt32
    fileprivate var version: String
    fileprivate var read: [SceneThing]
    fileprivate var change: SceneChange
    /// Of the thing that is placed, along the scene's axes in millimetres.
    var size: [Double]
    /// What the kernel said is wrong with its shape.
    var wrong: [String]
}

nonisolated enum SceneSearch: Sendable {
    case found(SceneProposal)
    case nowhere(SceneSpot)
    /// Another file has this path.
    case taken
    case impossible
}

/// A project's model in words: its files and values.
nonisolated struct ScenePlain: Sendable {
    var version: String
    var files: [String: String]
    var start: String
    var overrides: [String: String]
    var items: [SceneItem]
    var canUndo: Bool
    var canRedo: Bool
}

/// What is drawn now.
nonisolated struct SceneNews: Sendable {
    /// How many asks are in it.
    var asks: Int
    var scene: ModelScene?
    /// Why the model is not drawn as it is now.
    var failure: String?
    /// Nothing more is coming until somebody asks for something.
    var isSettled: Bool
}

/// Owns a project's scene and its copies on the GPU. Everything it is asked is done in turn and off the main thread,
/// because a change is on disk before it is answered. Models are built on a thread of their own, so no change waits for one.
actor SceneKeeper {
    private let queue = DispatchSerialQueue(label: "com.taucad.revzero.scene", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }
    private let jobs = DispatchQueue(label: "com.taucad.revzero.scene.jobs", qos: .userInitiated)

    /// The viewer, the room and the pictures all draw what this one shows.
    private static let surface: UInt32 = 0

    /// Only the newest is kept for whoever listens.
    nonisolated let news: AsyncStream<SceneNews>
    private let teller: AsyncStream<SceneNews>.Continuation
    private let host: SceneHost
    private let device: any MTLDevice
    private var asks = 0
    private var isShown = false
    private var meshes: [UInt64: GPUMesh] = [:]
    private var pictures: [UInt64: GPUPicture] = [:]
    private var texts: [String: String] = [:]
    private var last: ModelScene?
    /// All that the assistant and its helpers do goes by one name, which the scene gives out.
    private var agent: String?
    private var cameras = SceneKeeper.surface
    /// Those who wait for what a camera reads to be built.
    private var waiting: [UInt32: CheckedContinuation<Void, Never>] = [:]
    /// How long the jobs of the model that is being made took so far.
    private var worked = Duration.zero

    /// Reads the scene in a project's folder, or starts one from its plain files.
    @concurrent
    static func open(_ project: Project, files: [ProjectFile], in folder: URL, device: any MTLDevice) async throws -> SceneKeeper {
        try SceneKeeper(project, files: files, in: folder, device: device)
    }

    private init(_ project: Project, files: [ProjectFile], in folder: URL, device: any MTLDevice) throws {
        var chance = SystemRandomNumberGenerator()
        host = try SceneHost.open(
            folder: folder.path(percentEncoded: false), geometry: EngineHost.folder()?.path(percentEncoded: false),
            cacheBytes: memoryPlan(available: UInt64(EngineHost.available)).engineCacheBytes, project: project.id.uuidString,
            seed: Data((0..<32).map { _ in UInt8.random(in: .min ... .max, using: &chance) }),
            plainFiles: SceneChange(
                files: files, start: project.start, values: project.overrides.map { SceneValue(name: $0.key, literal: $0.value) }, items: []
            )
        )
        self.device = device
        (news, teller) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(1))
    }

    deinit { teller.finish() }

    // MARK: - The model

    func ask(_ ask: SceneAsk) throws -> SceneAnswer {
        // Also when it could not be kept: whoever waits for this one waits no longer.
        asks += 1
        defer { goOn() }
        return switch ask {
        case .change(let change): try host.change(change: change)
        case .hold(let things): try host.hold(things: things)
        case .drag(let change): try host.drag(change: change)
        case .lift: try host.lift()
        case .undo: try host.undo()
        case .redo: try host.redo()
        case .propose(let proposal): try land(proposal)
        }
    }

    /// The model as it is on the screen.
    func plain() -> ScenePlain { plain(host.page()) }

    /// The model to write into the project's plain files. When that is done, say so with `copied`.
    func copy() throws -> ScenePlain { plain(try host.copy()) }

    func copied(_ version: String) throws { try host.copied(version: version) }

    private func plain(_ page: ScenePage) -> ScenePlain {
        var texts: [String: String] = [:], files: [String: String] = [:]
        for file in page.files where modelPath(path: file.path) == file.path || file.path == page.start {
            let text = self.texts[file.content] ?? host.content(content: file.content).flatMap { String(data: $0, encoding: .utf8) }
            texts[file.content] = text
            files[file.path] = text
        }
        self.texts = texts
        return ScenePlain(
            version: page.version, files: files, start: page.start,
            overrides: Dictionary(page.values.map { ($0.name, $0.literal) }) { first, _ in first }, items: page.items,
            canUndo: page.canUndo, canRedo: page.canRedo
        )
    }

    // MARK: - Placing

    /// Build a thing where nobody sees it, and find where it can stand. What is found has to be asked
    /// for with `SceneAsk.propose`: until then its shape is kept.
    func find(_ placing: ScenePlacing) async -> SceneSearch {
        let page = host.page()
        var change = SceneChange(files: [], start: nil, values: [], items: [])
        let item: String
        switch placing.thing {
        case .there(let there): item = there
        case .new(let name, let path, let text):
            item = host.newItem()
            if let text {
                let there = plain(page).files[path]
                guard there == nil || there == text else { return .taken }
                if there == nil { change.files = [ProjectFile(path: path, bytes: Data(text.utf8))] }
            }
            change.items = [
                SceneItemChange(item: item, change: .there(is: true)), SceneItemChange(item: item, change: .model(path: path)),
                SceneItemChange(item: item, change: .name(name: name)),
            ]
        }
        cameras += 1
        let camera = cameras
        guard host.openCamera(name: camera, version: page.version, laid: change) else { return .impossible }
        goOn()
        if host.landmarks(name: camera) == nil { await withCheckedContinuation { waiting[camera] = $0 } }
        let spot = host.spot(name: camera, item: item, beside: placing.beside, side: placing.side, gap: placing.gap)
        guard case .here(let rows, let read) = spot else {
            drop(camera)
            return .nowhere(spot)
        }
        change.items.append(SceneItemChange(item: item, change: .place(rows: rows)))
        let landmark = host.landmarks(name: camera)?.first { $0.item == item }
        let size = landmark?.solid.map { zip($0.min, $0.max).map { $1 - $0 } } ?? []
        return .found(SceneProposal(camera: camera, version: page.version, read: read, change: change, size: size, wrong: landmark?.wrong ?? []))
    }

    /// Its shape is in the store until this is answered, so the thing is there at once in its place.
    private func land(_ proposal: SceneProposal) throws -> SceneAnswer {
        defer { host.closeCamera(name: proposal.camera) }
        let agent = try agent ?? host.admit()
        self.agent = agent
        return try host.propose(
            agent: agent, request: host.newRequest(), version: proposal.version, read: proposal.read, change: proposal.change
        )
    }

    private func drop(_ camera: UInt32) {
        host.closeCamera(name: camera)
        goOn()
    }

    /// Whoever waits for a camera whose shapes are all there.
    private func wake() {
        for camera in waiting.keys.filter({ host.landmarks(name: $0) != nil }) { waiting.removeValue(forKey: camera)?.resume() }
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

    private func finished(_ job: SceneJob, in took: Duration) {
        worked += took
        host.finish(job: job)
        goOn()
    }

    private func tell() {
        var drawing = fetched()
        // Each time there is no room, the surface goes back to a smaller or an older shape, or to none.
        while !drawing.refused.isEmpty {
            host.didNotFit(meshes: drawing.refused)
            drawing = fetched()
        }
        let now = drawing.now
        if let build = now.build {
            // A picture that cannot be read leaves the part in its plain colour.
            pictures = build.pictures.reduce(into: [:]) { kept, picture in
                kept[picture.key] = pictures[picture.key] ?? host.picture(path: picture.path).flatMap { GPUPicture($0, device: device) }
            }
            if last.map({ !Self.looksSame($0.build, build) }) ?? true {
                var next = ModelScene(build: build, meshes: meshes.filter { drawing.keys.contains($0.key) }, pictures: pictures)
                next.build.milliseconds = worked / .milliseconds(1)
                next.handover = Handover(last.map { Arrival(of: next, after: $0, device: device) })
                last = next
            }
        }
        // A picture holds what it draws by itself, so an older one never misses a mesh that goes.
        host.shows(name: Self.surface, turn: now.turn)
        if now.settled { worked = .zero }
        teller.yield(SceneNews(asks: asks, scene: last, failure: now.troubles.first, isSettled: now.settled))
    }

    /// What to draw, with every mesh of it that the GPU has room for.
    private func fetched() -> (now: SceneDrawing, keys: Set<UInt64>, refused: [UInt64]) {
        let now = host.draw(name: Self.surface)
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
        teller.finish()
        for continuation in waiting.values { continuation.resume() }
        waiting = [:]
    }
}
