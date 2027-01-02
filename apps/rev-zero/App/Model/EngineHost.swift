import Foundation
import Metal
import RevZeroCore
import os

/// A finished build with every mesh it needs already on the GPU.
nonisolated struct ModelScene: Sendable {
    var build: Build
    var meshes: [UInt64: GPUMesh]
    var pictures: [UInt64: GPUPicture]
    var id = UUID()
    /// Not all of the model: some parts shown alone.
    var excerpt: Excerpt?
    /// How it follows from the scene before, for whoever shows it first.
    var handover = Handover(nil)
    /// What the joints of each thing do to its parts, for a hand that works them. Without those that have no joint to work.
    var poses: [ItemPoses] = []

    /// The same of one thing. `nil` is the project's own model.
    func poses(of item: String?) -> Poses? { poses.first { $0.item == item }?.poses }
}

/// Runs the native engine off the main thread, one call at a time, and owns the GPU copies.
///
/// An open project is drawn from its scene (`SceneKeeper`). This one reads its controls and measures it, and builds the
/// models that nobody has open.
///
/// The engine hands each mesh over once and keeps none, so a model's triangles exist once in memory.
actor EngineHost {
    /// Engine calls block for as long as a boolean takes. They get a thread of their own, because
    /// blocking one of Swift's shared threads would stall unrelated work.
    private let queue = DispatchSerialQueue(label: "com.taucad.revzero.engine", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    private let engine: Engine
    private let device: any MTLDevice
    private let gpuBudget: Int
    private var isBehind = false
    private var meshes: [UInt64: GPUMesh] = [:]
    /// Those of the last build.
    private var pictures: [UInt64: GPUPicture] = [:]
    /// Mesh keys of recent builds, newest last: what to keep when over budget.
    private var recent: [UInt64: Int] = [:]
    private var generation = 0
    private var last: ModelScene?

    /// `folder` is where finished geometry is kept, if not with that of every other project. The meshes of `scene` are on
    /// the GPU already, so the first build brings only what it lacks.
    /// `besideScene` is for the project that is open, whose scene has most of the memory for geometry.
    /// `alone` is for timing: it uses nothing that another engine has in memory.
    init(
        device: any MTLDevice, project: Project, files: [ProjectFile], folder: URL? = nil, besideScene: Bool = false, scene: ModelScene? = nil,
        alone: Bool = false
    ) {
        let plan = memoryPlan(available: UInt64(Self.available))
        let cacheBytes = besideScene ? Self.cacheBytes(besideScene: true) : plan.engineCacheBytes
        let place = (folder ?? Self.folder())?.path(percentEncoded: false)
        engine = alone ? Engine.alone(cacheBytes: cacheBytes, folder: place) : Engine(cacheBytes: cacheBytes, folder: place)
        engine.setEntry(path: project.start)
        engine.setFiles(files: files)
        gpuBudget = Int(plan.gpuBytes)
        self.device = device
        meshes = scene?.meshes ?? [:]
        pictures = scene?.pictures ?? [:]
        recent = meshes.mapValues { _ in 0 }
    }

    /// An open project has two engines, and together they keep to the share that is proved for one.
    nonisolated static func cacheBytes(besideScene: Bool) -> UInt64 {
        let share = memoryPlan(available: UInt64(available)).engineCacheBytes
        return besideScene ? share / 4 : share - share / 4
    }

    /// The same for the project that is opened, off the main thread.
    @concurrent nonisolated static func start(_ project: Project, files: [ProjectFile], showing scene: ModelScene?, on device: any MTLDevice) async -> EngineHost {
        EngineHost(device: device, project: project, files: files, besideScene: true, scene: scene)
    }

    /// Bytes the app may still use. The simulator has no limit and says 0, which would leave no room for caches,
    /// so it counts as a phone with two gibibytes to spare.
    nonisolated static var available: Int {
        #if targetEnvironment(simulator)
        2 * 1_024 * 1_048_576
        #elseif os(macOS)
        // A Mac sets no limit. Half of its memory leaves room for its other apps.
        Int(ProcessInfo.processInfo.physicalMemory / 2)
        #else
        let left = os_proc_available_memory()
        // A Mac may set no limit and say 0 too. Half of its memory leaves room for its other apps.
        guard left == 0, ProcessInfo.processInfo.isiOSAppOnMac else { return left }
        return Int(ProcessInfo.processInfo.physicalMemory / 2)
        #endif
    }

    func build(source: String, overrides: [ParameterOverride]) throws -> ModelScene {
        let build = try engine.build(source: source, overrides: overrides, held: Array(meshes.keys))
        generation += 1
        var scene: [UInt64: GPUMesh] = [:]
        for key in Set(build.instances.map(\.meshKey)) {
            if meshes[key] == nil, let mesh = engine.takeMesh(key: key) {
                guard let uploaded = GPUMesh(mesh, device: device) else {
                    throw EngineError.Geometry(reason: "This model needs more memory than the app may use")
                }
                meshes[key] = uploaded
            }
            scene[key] = meshes[key]
            recent[key] = generation
        }
        // A picture that cannot be read leaves the part in its plain colour.
        pictures = build.pictures.reduce(into: [:]) { kept, picture in
            kept[picture.key] = pictures[picture.key] ?? engine.picture(path: picture.path).flatMap { GPUPicture($0, device: device) }
        }
        trim()
        var next = ModelScene(build: build, meshes: scene, pictures: pictures)
        next.handover = Handover(last.map { Arrival(of: next, after: $0, device: device) })
        last = next
        return next
    }

    /// The finished model of a project that nobody has open, or `nil` where there is none or the task is cancelled. One
    /// that had to be made is kept on the disk.
    @concurrent nonisolated static func model(of project: Project, files: [ProjectFile], on device: any MTLDevice) async -> ModelScene? {
        guard let text = files.first(where: { $0.path == project.start })?.bytes.flatMap({ String(data: $0, encoding: .utf8) }), !Task.isCancelled
        else { return nil }
        let host = EngineHost(device: device, project: project, files: files)
        let scene = await withTaskCancellationHandler { try? await host.build(source: text, overrides: project.overrideList) } onCancel: { host.stop() }
        if scene != nil { Task(priority: .utility) { await host.save() } }
        return scene
    }

    /// Tell the engine what the project's files say now. It does not wait for a build, which keeps the files it began with.
    nonisolated func setFiles(_ files: [String: String], start: String, insteadOf old: [String: String]) {
        let gone = old.keys.filter { files[$0] == nil }.map { ProjectFile(path: $0, bytes: nil) }
        let changed = files.filter { old[$0.key] != $0.value }.map { ProjectFile(path: $0.key, bytes: Data($0.value.utf8)) }
        engine.setFiles(files: gone + changed)
        engine.setEntry(path: start)
    }

    /// What the person can change. It reads text and makes no geometry, and does not wait for a build.
    /// `nil` when the text cannot be read, which is not the same as a model that offers nothing.
    /// Of the values only those count that choose a variant, which can bring something to change.
    nonisolated func controls(source: String, overrides: [ParameterOverride] = []) -> [Parameter]? { engine.controls(source: source, overrides: overrides) }

    /// What the model says of itself, for the values in force. Like `controls`, it only reads text.
    nonisolated func facts(source: String, overrides: [ParameterOverride]) -> ModelFacts { engine.facts(source: source, overrides: overrides) }

    /// The model's circuit beside a board on the desk. It reads the parts that the model is made of, so not on the main thread,
    /// and it does not wait for a build.
    @concurrent nonisolated func bench(source: String, overrides: [ParameterOverride]) async throws -> BenchReading? {
        try engine.bench(source: source, overrides: overrides)
    }

    /// Measure the model. Meshes stay in the engine, so nothing on screen changes. With its parts joined, no matter is
    /// counted twice where they run into each other, and `ways` adds what would go wrong when each is made in its way.
    func inspect(source: String, overrides: [ParameterOverride], expected: Expectation?, for ways: Ways? = nil, joined: Bool) throws -> Inspection {
        try engine.inspect(source: source, overrides: overrides, expected: expected, ways: ways, joined: joined)
    }

    /// What each part weighs, and how much material it takes when it is made as `ways` says. Nothing on screen changes.
    func weigh(source: String, overrides: [ParameterOverride], ways: Ways) throws -> Weighing {
        try engine.weigh(source: source, overrides: overrides, ways: ways)
    }

    /// End the running build and refuse later ones. It does not wait its turn behind that build.
    nonisolated func stop() { engine.stop() }

    /// Finished geometry, shared by every project. It is kept outside Caches, which the system empties
    /// while the app is away, because opening a large model at once depends on it. It stays out of
    /// backups, because it can always be built again.
    nonisolated static func folder() -> URL? {
        var folder = URL.applicationSupportDirectory.appending(path: "Geometry", directoryHint: .isDirectory)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try folder.setResourceValues(values)
            return folder
        } catch {
            Logger(subsystem: "com.taucad.revzero", category: "engine")
                .error("Geometry will not be kept: \(error, privacy: .public)")
            return nil
        }
    }

    /// Put the last build on disk, a piece at a time, so a new edit never waits for more than one.
    func save() async {
        while !Task.isCancelled, engine.saveNext() { await Task.yield() }
    }

    /// Delete the geometry used longest ago once there is more than the disk can spare.
    func tidy() {
        guard let free = Self.free else { return }
        engine.tidy(free: free)
    }

    /// What the disk can spare, or `nil` when that is not known, which is no reason to delete anything.
    nonisolated static var free: UInt64? {
        let values = try? URL.applicationSupportDirectory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return values?.volumeAvailableCapacityForImportantUsage.map { UInt64(max(0, $0)) }
    }

    /// Whether nobody sees the model now. Then it keeps no older geometry.
    func stand(behind isBehind: Bool) {
        self.isBehind = isBehind
        if isBehind { releaseMemory() }
    }

    /// Give back everything except what is on screen, which the scene itself holds.
    func releaseMemory() {
        // What is waiting for the disk goes there now instead of being lost.
        while engine.saveNext() {}
        engine.clear()
        last = nil
        meshes.removeAll()
        pictures.removeAll()
        recent.removeAll()
    }

    /// Keep older meshes for instant undo and scrubbing, oldest out first once over budget.
    private func trim() {
        var held = meshes.values.reduce(0) { $0 + $1.byteCount } + pictures.values.reduce(0) { $0 + $1.byteCount }
        for (key, used) in recent.sorted(by: { $0.value < $1.value }) {
            guard isBehind || held > gpuBudget || used + 16 < generation, used < generation else { continue }
            held -= meshes.removeValue(forKey: key)?.byteCount ?? 0
            recent[key] = nil
        }
    }
}

/// Some parts of a model, shown without the others.
nonisolated struct Excerpt: Sendable {
    var names: Set<String>
    /// Where each of its instances is in the whole build, and how many that has.
    var places: [Int]
    var count: Int
}

nonisolated extension ModelScene {
    /// Whether the model has these parts and others beside them, so that showing them alone makes a difference.
    func hasMore(than names: Set<String>) -> Bool {
        !names.isEmpty && hasMoreThan(names: Array(names), seen: build.instances.filter { $0.mode != .background }.map(\.name))
    }

    /// The names that parts of an older build have here. Every copy of a part stays that when there are more or fewer.
    func names(for names: Set<String>, in old: ModelScene?) -> Set<String> {
        Set(namesAfter(names: Array(names), were: (old?.build.parts ?? []).map(\.names), rows: build.parts.map(\.names), here: build.instances.compactMap(\.name)))
    }

    /// Only these parts, or the whole model without any, arriving from what was shown last.
    ///
    /// It has the meshes of the whole, so nothing is built or sent to the GPU, and it glides like any other scene.
    @MainActor func showing(_ names: Set<String>, after last: ModelScene?) -> ModelScene {
        if names.isEmpty, last?.excerpt == nil { return self }
        var scene = self
        scene.id = UUID()
        if !names.isEmpty {
            let places = build.instances.indices.filter { build.instances[$0].name.map(names.contains) == true }
            scene.excerpt = Excerpt(names: names, places: places, count: build.instances.count)
            scene.build.instances = places.map { build.instances[$0] }
            scene.build.bounds = box(of: nil, parts: names).map { box in
                Bounds(min: [box.low.x, box.low.y, box.low.z].map { Double($0) }, max: [box.high.x, box.high.y, box.high.z].map { Double($0) })
            }
        }
        // What the engine matched is known by the meshes, so it holds for some of the parts too.
        let passages = handover.take()?.passages ?? [:]
        scene.handover = Handover(last.map { last in
            var arrival = Arrival(scene, instead: last)
            arrival.passages = passages
            return arrival
        })
        return scene
    }

    /// How high the grid lies: under what stands on the ground or reaches below it, and right under a part shown alone.
    var foot: Float {
        guard let low = build.bounds.flatMap({ SIMD3<Float>($0.min) })?.z else { return 0 }
        return excerpt == nil ? min(low, 0) : low
    }
}
