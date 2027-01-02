import Foundation
import Metal
import RevZeroCore

/// Builds every example once, so that two devices or two versions can be compared.
nonisolated struct Trial: Sendable {
    var done: Int
    static let count = Example.all.count

    /// One row for each example, in their order. It ends early when its task is cancelled.
    static func rows(device: any MTLDevice) -> AsyncStream<TrialRow> {
        AsyncStream { rows in
            let work = Task {
                let folder = URL.temporaryDirectory.appending(path: "Trial", directoryHint: .isDirectory)
                for example in Example.all where !Task.isCancelled {
                    // An engine and a store of its own, with nothing in them, so that everything is made anew.
                    try? FileManager.default.removeItem(at: folder)
                    let row = await time(example, in: folder, device: device)
                    // One that was stopped half-way says nothing about the device.
                    if !Task.isCancelled { rows.yield(row) }
                }
                try? FileManager.default.removeItem(at: folder)
                rows.finish()
            }
            rows.onTermination = { _ in work.cancel() }
        }
    }

    private static func time(_ example: Example, in folder: URL, device: any MTLDevice) async -> TrialRow {
        var row = TrialRow(example: example.name)
        do {
            guard let origin = example.folder else { throw AppError.noExample }
            let store = ProjectStore(root: folder.appending(path: "Projects", directoryHint: .isDirectory))
            let project = Project(name: example.name, entry: example.entry, with: nil)
            try await store.add(project, from: origin)
            let files = try await store.files(of: project)
            let source = files.first { $0.path == project.start }?.bytes.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            row.kernel = Measurements.kernel(startingIn: project.start, source: source)
            let geometry = folder.appending(path: "Geometry", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: geometry, withIntermediateDirectories: true)

            let engine = EngineHost(device: device, project: project, files: files, folder: geometry, alone: true)
            let first = try await time(source, with: [], in: engine)
            row.first = first.milliseconds
            row.triangles = Int(first.scene.build.triangleCount)
            row.kernel = Measurements.kernel(of: first.scene.build, startingIn: project.start, source: source)
            row.memory = Footprint.read()?.now
            await engine.save()
            if let change = engine.controls(source: source)?.lazy.compactMap(nudge).first {
                row.change = try await time(source, with: [change], in: engine).milliseconds
            }
            // As after a new start of the app: only the disk knows the model.
            let next = EngineHost(device: device, project: project, files: files, folder: geometry, alone: true)
            row.again = try await time(source, with: [], in: next).milliseconds
        } catch {
            row.problem = message(for: error)
        }
        return row
    }

    private static func time(
        _ source: String, with overrides: [ParameterOverride], in engine: EngineHost
    ) async throws -> (scene: ModelScene, milliseconds: Double) {
        let clock = ContinuousClock()
        let start = clock.now
        let scene = try await withTaskCancellationHandler {
            try await engine.build(source: source, overrides: overrides)
        } onCancel: {
            engine.stop()
        }
        return (scene, (clock.now - start) / .milliseconds(1))
    }

    /// The smallest change a slider can make.
    private static func nudge(_ parameter: Parameter) -> ParameterOverride? {
        guard case .slider(let min, let max, let grid) = parameter.control, let value = literalNumber(literal: parameter.literal) else { return nil }
        let step = grid ?? (max - min) / 100
        guard step > 0 else { return nil }
        let next = value + step <= max ? value + step : value - step
        return next >= min ? ParameterOverride(name: parameter.name, literal: writtenNumber(number: next)) : nil
    }
}

nonisolated struct TrialLog: Codable, Sendable {
    var heatBefore: String
    var heatAfter: String?
    var rows: [TrialRow] = []
}

/// Times in milliseconds, memory in megabytes.
nonisolated struct TrialRow: Codable, Sendable {
    let example: String
    var kernel = ""
    /// Everything made.
    var first: Double?
    /// After one slider moved by one step.
    var change: Double?
    /// Opened again from the disk.
    var again: Double?
    var triangles = 0
    var memory: Double?
    var problem: String?

    init(example: String) { self.example = example }
}

/// Builds the examples of exact shapes with both kernels, and times each step. The core does all of it (`kernel_trial.rs`) and
/// writes the lines. This adds what only the system knows: memory and heat.
nonisolated enum KernelTiming {
    static let examples = Example.all.filter { modelKind(path: $0.entry) == .exact }
    /// Stands at the end of the lines when the app did not live to see theirs.
    static let closed = "Rev0 closed by itself before the next line"

    typealias Add = @MainActor @Sendable ([String], _ isDone: Bool) -> Void

    /// `add` gets lines as they come, and hears when an example is done.
    @concurrent static func run(_ examples: [Example], add: Add) async throws {
        await add(["Heat: \(Measurements.name(of: ProcessInfo.processInfo.thermalState)) at the start"], false)
        for example in examples {
            let trial = KernelTrial(files: try example.files(), entry: example.entry)
            await add([example.name], false)
            for look in kernelLooks() {
                var lines = try await apart(trial) { try $0.look(at: look) }
                let memory = Footprint.read().map { "\(Report.whole($0.now)) MB, \(Report.whole($0.most)) at most so far" } ?? "-"
                if !lines.isEmpty { lines[0] += "; \(memory), \(Measurements.name(of: ProcessInfo.processInfo.thermalState))" }
                await add(lines, false)
            }
            await add([], true)
        }
    }

    /// Does it on a thread of its own, because the core waits there.
    private static func apart<T: Sendable>(_ trial: KernelTrial, _ work: @escaping @Sendable (KernelTrial) throws -> T) async throws -> T {
        try Task.checkCancellation()
        do {
            return try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { answer in
                    DispatchQueue(label: "com.taucad.revzero.kernels", qos: .userInitiated).async { answer.resume(with: Result { try work(trial) }) }
                }
            } onCancel: { trial.stop() }
        } catch {
            // The core says that it was stopped in words of its own.
            try Task.checkCancellation()
            throw error
        }
    }
}

private nonisolated extension Example {
    /// Its scripts, as the app has them in its bundle.
    func files() throws -> [ProjectFile] {
        guard let folder, let found = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil) else { throw AppError.noExample }
        let root = folder.standardizedFileURL.pathComponents.count
        return try found.compactMap { $0 as? URL }.filter { $0.pathExtension == "ts" }.map { file in
            ProjectFile(path: file.standardizedFileURL.pathComponents.dropFirst(root).joined(separator: "/"), bytes: try Data(contentsOf: file))
        }
    }
}
