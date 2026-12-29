import Foundation
import Metal
import RevZeroCore

/// Times an analysis on this device: a wall bracket with 300 N on it, worked out on the graphics processor and on the
/// processor, then for a while without a rest, and how fast air could flow. The lines go into the speed report.
nonisolated enum FieldTrial {
    /// How long it goes on without a rest, to see what heat does.
    private static let long = Duration.seconds(30)

    @concurrent static func lines(device: any MTLDevice, add: @MainActor @Sendable (String) -> Void) async throws {
        guard let library = device.makeDefaultLibrary() else { throw FieldError.noGraphics }
        let before = ProcessInfo.processInfo.thermalState
        for side in [1.0, 0.5] {
            let bench = try fieldBench(millimetres: side)
            let start = ContinuousClock.now
            let runner = try FieldRunner(FieldPlan(bench.plan()), device: device, library: library)
            let ready = ContinuousClock.now - start
            for good in [1e-3, 1e-6] {
                let one = try await solve(bench, to: good, on: runner)
                await add("Bracket, \(Report.one(side)) mm cubes, \(bench.unknowns()) unknowns, to \(good): \(one.text), sinks \(bench.sinks()) mm")
            }
            await add("  ready after \(ms(ready)), \(await runner.size / 1_048_576) MB for the graphics processor, \(Footprint.read().map { Report.whole($0.now) } ?? "-") MB in all")
            if side == 1 {
                let start = ContinuousClock.now
                let sinks = bench.sinksOnProcessor(good: 1e-6)
                await add("  on the processor alone: \(ms(ContinuousClock.now - start)), sinks \(sinks) mm")
                try await add(rest(bench, on: runner))
            }
        }
        for (name, bytes) in [("flow_full", 4), ("flow_half", 2)] {
            let speed = try await FlowSpeed.measure(name, bytes: bytes, side: 96, steps: 60, device: device, library: library)
            await add("Flow, 96 cubes a side, \(bytes) bytes a number: \(Report.whole(speed)) million cubes a second")
        }
        await add("Heat: \(Measurements.name(of: before)) at the start, \(Measurements.name(of: ProcessInfo.processInfo.thermalState)) at the end")
    }

    private struct One {
        var all = Duration.zero
        var graphics = 0.0
        var steps = 0
        var rounds = 0
        var text: String { "\(ms(all)), \(Report.one(graphics * 1_000)) ms of it on the graphics processor, \(steps) steps in \(rounds) rounds" }
    }

    /// The core works out what is missing, the graphics processor a correction, until it is good enough.
    private static func solve(_ bench: FieldBench, to good: Double, on runner: FieldRunner) async throws -> One {
        let watch = await FieldWatch()
        defer { Task { @MainActor in watch.stopListening() } }
        var one = One()
        let start = ContinuousClock.now
        bench.begin(good: good)
        while let round = try bench.right() {
            bench.take(correction: try await watch.correct(round.right, to: round.share, on: runner))
            one.rounds += 1
        }
        one.all = ContinuousClock.now - start
        (one.graphics, one.steps) = await (watch.time, watch.steps)
        return one
    }

    private static func rest(_ bench: FieldBench, on runner: FieldRunner) async throws -> String {
        let start = ContinuousClock.now
        var times: [Duration] = []
        while ContinuousClock.now - start < long {
            try Task.checkCancellation()
            times.append(try await solve(bench, to: 1e-3, on: runner).all)
        }
        guard let first = times.first, let last = times.last else { return "  nothing" }
        return "  \(times.count) times in \(ms(long)): \(ms(first)) at first, \(ms(last)) at last"
    }

    private static func ms(_ time: Duration) -> String { "\(Report.one(time / .milliseconds(1))) ms" }
}
