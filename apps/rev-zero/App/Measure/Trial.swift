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

            let engine = EngineHost(device: device, project: project, files: files, folder: geometry)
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
            let next = EngineHost(device: device, project: project, files: files, folder: geometry)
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
