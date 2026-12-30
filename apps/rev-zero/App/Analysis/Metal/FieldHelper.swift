import Foundation
import Metal
import RevZeroCore
import Synchronization
import os

/// Lets the core's solvers use the graphics processor (`core/src/field_help.rs`). It decides nothing. What it cannot do it
/// answers with nothing, and the core goes on with the processor.
///
/// The core waits for each answer on the thread that asks, so that has to be one of its own, as `StudySource` has: never the
/// main thread, and none that Swift's tasks share.
nonisolated final class FieldHelper: FieldHelp {
    /// What it has done, for the timing in Settings.
    struct Spent {
        /// Seconds on the graphics processor, steps and how often it was asked.
        var time = 0.0, steps = 0, rounds = 0
        /// The same for the steps of a flow, by how a number was kept.
        var flow: [FlowRunner.Kept: (time: Double, steps: Int)] = [:]
        /// In bytes, of the last one.
        var size = 0
        /// Why the core had to go on without it.
        var problem: String?
    }

    /// Its count begins anew each time it is read.
    final class Count: Sendable {
        private let spent = Mutex(Spent())

        func add(_ change: (inout Spent) -> Void) { spent.withLock { change(&$0) } }
        func read() -> Spent { spent.withLock { spent in defer { spent = Spent() }; return spent } }
    }

    private let device: any MTLDevice
    private let library: any MTLLibrary
    let count = Count()

    init?(device: any MTLDevice) {
        guard let library = device.makeDefaultLibrary() else { return nil }
        (self.device, self.library) = (device, library)
    }

    func field(lists: FieldLists) -> (any FieldSeat)? {
        waited(count) { [device, library, count] in
            let runner = try FieldRunner(FieldPlan(lists), device: device, library: library)
            count.add { $0.size = runner.size }
            return Seat(runner: runner, count: count)
        }
    }

    func flow(lists: FlowLists) -> (any FlowSeat)? {
        waited(count) { [device, library, count] in
            Current(runner: try await FlowRunner(FlowPlan(lists), from: lists.now, kept: .half, device: device, library: library), count: count)
        }
    }

    private final class Seat: FieldSeat {
        private let runner: FieldRunner
        private let count: Count

        init(runner: FieldRunner, count: Count) { (self.runner, self.count) = (runner, count) }

        func correct(round: FieldRound, lumps: FieldMoves, stop: FieldStop) -> FieldFound? {
            waited(count, until: stop) { [runner, count] in
                // The processor can go on from here, so nobody waits until the app is back.
                let watch = await FieldWatch(hasOther: true)
                defer { Task { @MainActor in watch.stopListening() } }
                let found = try await watch.correct(round.right, isFresh: round.isFresh, to: round.share, on: runner) { try lumps.moves(missing: $0) }
                let (time, steps) = await (watch.time, watch.steps)
                count.add { ($0.time, $0.steps, $0.rounds) = ($0.time + time, $0.steps + steps, $0.rounds + 1) }
                return FieldFound(correction: found, steps: UInt32(steps))
            }
        }
    }

    /// A flow has to begin again on the processor, so it rather waits until the app is back.
    private final class Current: FlowSeat {
        private let runner: FlowRunner
        private let count: Count

        init(runner: FlowRunner, count: Count) { (self.runner, self.count) = (runner, count) }

        func run(steps: UInt32, isExact: Bool, stop: FieldStop) -> Data? {
            waited(count, until: stop) { [runner, count] in
                let watch = await FieldWatch(hasOther: false)
                defer { Task { @MainActor in watch.stopListening() } }
                let kept: FlowRunner.Kept = isExact ? .full : .half
                try await runner.keep(kept)
                let felt = try await watch.flow(Int(steps), on: runner)
                let time = await watch.time
                count.add { spent in
                    let before = spent.flow[kept] ?? (0, 0)
                    spent.flow[kept] = (before.time + time, before.steps + Int(steps))
                }
                return felt
            }
        }

        func now() -> Data? { waited(count) { [runner] in try await runner.now() } }
    }
}

/// Does the work elsewhere, and holds this thread until it is done or no longer wanted. Nothing when it failed.
private nonisolated func waited<T: Sendable>(
    _ count: FieldHelper.Count, until stop: FieldStop? = nil, _ work: @escaping @Sendable () async throws -> T
) -> T? {
    let done = DispatchSemaphore(value: 0), found = OSAllocatedUnfairLock<T?>(initialState: nil)
    let task = Task.detached(priority: .userInitiated) {
        defer { done.signal() }
        do {
            let answer = try await work()
            found.withLock { $0 = answer }
        } catch is CancellationError {
        } catch {
            count.add { $0.problem = "\(error)" }
            Logger(subsystem: "com.taucad.revzero", category: "analysis").error("Goes on without the graphics processor: \(error, privacy: .public)")
        }
    }
    while done.wait(timeout: .now() + .milliseconds(100)) == .timedOut {
        if stop?.isSet() == true { task.cancel() }
    }
    return found.withLock { $0 }
}
