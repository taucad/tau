import Foundation
import Metal
import RevZeroCore

/// Times an analysis on this device: a wall bracket with 300 N on it and then with heat in it, a box in the wind and oil through a tube, each
/// with the graphics processor and without, as the core's studies ask for them. The lines go into the speed report.
nonisolated enum FieldTrial {
    /// How long it goes on without a rest, to see what heat does.
    private static let long = Duration.seconds(30)

    typealias Add = @MainActor @Sendable (String) -> Void

    @concurrent static func lines(device: any MTLDevice, add: Add) async throws {
        guard let helper = FieldHelper(device: device) else { throw FieldError.noGraphics }
        let before = ProcessInfo.processInfo.thermalState
        for (side, isHeat) in [(1.0, false), (0.5, false), (0.5, true)] {
            try await bracket(side, isHeat: isHeat, helper: helper, add: add)
        }
        try await flow(helper: helper, add: add)
        try await study(helper: helper, add: add)
        await add("Heat: \(Measurements.name(of: before)) at the start, \(Measurements.name(of: ProcessInfo.processInfo.thermalState)) at the end")
    }

    private static func bracket(_ side: Double, isHeat: Bool, helper: FieldHelper, add: Add) async throws {
        let bench = try fieldBench(millimetres: side, isHeat: isHeat)
        _ = helper.count.read()
        let (ready, _) = try await apart { _ in try bench.useHelp(help: helper) }
        let size = helper.count.read().size
        for good in [1e-3, 1e-6] {
            let (all, _) = try await apart { try bench.solve(good: good, stop: $0) }
            let spent = try checked(helper)
            let gives = bench.gives().map { isHeat ? "gets \($0 / 1_000) K warmer" : "sinks \($0) mm" } ?? "?"
            await add("Bracket\(isHeat ? " with heat in it" : ""), \(Report.one(side)) mm cubes, \(bench.unknowns()) unknowns, to \(good): \(ms(all)), \(Report.one(spent.time * 1_000)) ms of it on the graphics processor, \(spent.steps) steps in \(spent.rounds) rounds, \(gives)")
        }
        await add("  ready after \(ms(ready)), \(size / 1_048_576) MB for the graphics processor, \(Footprint.read().map { Report.whole($0.now) } ?? "-") MB in all")
        let found = bench.gives()
        if side == 1 { try await rest(bench, helper: helper, add: add) }
        #if targetEnvironment(simulator)
        // A simulator that has just started takes up to a minute for the finer one.
        guard side == 1 || isHeat else { return }
        #endif
        _ = try await apart { _ in try bench.useHelp(help: nil) }
        let (alone, _) = try await apart { try bench.solve(good: 1e-6, stop: $0) }
        // Both have less than a millionth of the load unanswered. More than this between them is a fault in one.
        guard let found, let own = bench.gives(), abs(found - own) <= 1e-5 * abs(own) else { throw FieldError.disagrees }
        await add("  on the processor alone: \(ms(alone)), and the same answer")
    }

    /// Without a rest, to see what heat does.
    private static func rest(_ bench: FieldWork, helper: FieldHelper, add: Add) async throws {
        let start = ContinuousClock.now
        var times: [Duration] = []
        while ContinuousClock.now - start < long { times.append(try await apart { try bench.solve(good: 1e-3, stop: $0) }.took) }
        _ = try checked(helper)
        guard let first = times.first, let last = times.last else { return }
        await add("  to 0.001 \(times.count) times in \(ms(long)): \(ms(first)) at first, \(ms(last)) at last")
    }

    /// A box in the wind.
    private static func flow(helper: FieldHelper, add: Add) async throws {
        let (all, answer) = try await apart { try flowBench(help: helper, stop: $0) }
        let spent = try checked(helper)
        // The core does the last step itself, so it knows whether the push on the box is what the air lost. If it were not,
        // it would have begun again on the processor.
        guard !spent.flow.isEmpty else { throw FieldError.disagrees }
        await add("Box in the wind, \(answer.cubes) cubes, \(answer.steps) steps: \(ms(all)), drag \(answer.drag[1]) N, \(answer.unaccounted) of it unaccounted for")
        for (kept, one) in spent.flow where one.time > 0 {
            await add("  \(kept.stride) bytes a number: \(Report.whole(Double(one.steps) * Double(answer.cubes) / one.time / 1e6)) million cubes a second")
        }
        #if !targetEnvironment(simulator)
        // The simulator on a busy Mac takes up to eight minutes for this.
        let (alone, own) = try await apart { try flowBench(help: nil, stop: $0) }
        await add("  on the processor alone: \(ms(alone)), drag \(own.drag[1]) N")
        guard abs(answer.drag[1] - own.drag[1]) <= 0.02 * abs(own.drag[1]) else { throw FieldError.disagrees }
        #endif
    }

    /// A whole study, as a project asks it: oil through a tube. What it costs is known from a formula.
    private static func study(helper: FieldHelper, add: Add) async throws {
        let bench = try studyBench()
        func pressure(_ desk: StudyDesk) async throws -> (took: Duration, gave: StudyOutcome) {
            try await withTaskCancellationHandler { try await apart { _ in try desk.answer(study: bench.study, parts: bench.parts) } } onCancel: { desk.stop() }
        }
        let (all, outcome) = try await pressure(.onDevice(helper))
        let spent = try checked(helper)
        // The core believes a flow only when it stands still in its own two steps. Without that it did it all by itself.
        guard let found = outcome.findings.first?.value, !spent.flow.isEmpty, abs(found - bench.known) <= 0.05 * bench.known else { throw FieldError.disagrees }
        await add("Oil through a tube, \(outcome.check.steps) steps: \(ms(all)), \(Report.one(spent.flow.values.reduce(0) { $0 + $1.time } * 1_000)) ms of it on the graphics processor, costs \(found) Pa, by the formula \(bench.known)")
        #if !targetEnvironment(simulator)
        let (alone, own) = try await pressure(.onDevice(nil))
        await add("  on the processor alone: \(ms(alone)), \(own.findings.first?.value ?? .nan) Pa")
        #endif
    }

    /// What was done since the last time. A core that had to go on without help would hide a fault here.
    private static func checked(_ helper: FieldHelper) throws -> FieldHelper.Spent {
        let spent = helper.count.read()
        if let problem = spent.problem { throw FieldError.stopped(problem) }
        return spent
    }

    /// Does it on a thread of its own, because the core waits there.
    private static func apart<T: Sendable>(_ work: @escaping @Sendable (FieldStop) throws -> T) async throws -> (took: Duration, gave: T) {
        let stop = FieldStop()
        try Task.checkCancellation()
        let start = ContinuousClock.now
        do {
            let gave = try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { answer in
                    DispatchQueue(label: "com.taucad.revzero.trial", qos: .userInitiated).async { answer.resume(with: Result { try work(stop) }) }
                }
            } onCancel: { stop.now() }
            return (ContinuousClock.now - start, gave)
        } catch {
            // The core says that it was stopped in words of its own.
            try Task.checkCancellation()
            throw error
        }
    }

    private static func ms(_ time: Duration) -> String { "\(Report.one(time / .milliseconds(1))) ms" }
}

nonisolated extension FieldPlan {
    init(_ lists: FieldLists) {
        self.init(
            unknowns: Int(lists.unknowns),
            levels: lists.levels.map { level in
                Level(
                    points: Int(level.points), cubes: level.cubes, around: level.around, inverse: level.inverse, film: level.film,
                    parents: level.parents, children: level.children, matrices: level.matrices
                )
            },
            passes: lists.passes.compactMap { pass in
                Kernel(rawValue: pass.kernel).map { Pass(kernel: $0, level: Int(pass.level), a: pass.a, b: pass.b, isSwapped: pass.isSwapped, isBreak: pass.isBreak) }
            },
            lumps: lists.lumps.map { Lumps(count: Int($0.count), of: $0.of, away: $0.away, order: $0.order, starts: $0.starts) }
        )
    }
}

nonisolated extension FlowPlan {
    init(_ lists: FlowLists) {
        self.init(
            size: SIMD3(Int(lists.size[0]), Int(lists.size[1]), Int(lists.size[2])), links: lists.links, first: lists.first, air: lists.air,
            sides: lists.sides.map { Side(end: $0.end, outside: $0.outside, width: Int($0.width), height: Int($0.height)) }
        )
    }
}
