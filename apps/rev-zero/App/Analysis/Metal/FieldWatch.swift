import Foundation
import RevZeroCore
#if os(iOS)
import UIKit
#endif

/// Asks the core before every batch what the graphics processor may do next (`field_run`, proved in `core/proofs`), and
/// tells it when the app goes away, the phone gets too hot or the work is no longer wanted.
///
/// One of these serves one solve, a correction at a time.
final class FieldWatch {
    private var run: FieldRun
    private var waiting: CheckedContinuation<FieldEffect, Never>?
    private var listening: [Task<Void, Never>] = []
    /// What the graphics processor has done so far, in seconds and steps.
    private(set) var time = 0.0
    private(set) var steps = 0

    /// With `hasOther` somebody else can go on with the work, so it is given up where it would have to wait.
    init(hasOther: Bool) {
        run = fieldRunInitial(isAway: Host.isInBackground, isHot: Self.isHot, hasOther: hasOther)
        #if os(iOS)
        listen(to: UIApplication.didEnterBackgroundNotification) { .away(isAway: true) }
        listen(to: UIApplication.willEnterForegroundNotification) { .away(isAway: false) }
        #endif
        listen(to: ProcessInfo.thermalStateDidChangeNotification) { .hot(isHot: Self.isHot) }
    }

    /// Below this the system slows the graphics processor down by itself.
    private static var isHot: Bool { ProcessInfo.processInfo.thermalState == .critical }

    private func listen(to name: Notification.Name, _ event: @escaping () -> FieldEvent) {
        listening.append(Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(named: name).map({ _ in }) { self?.take(event()) }
        })
    }

    func stopListening() {
        listening.forEach { $0.cancel() }
        listening = []
    }

    /// A correction that leaves at most `share` of `right` missing, or a little more when the core sees that no more can be had.
    func correct(_ right: Data, isFresh: Bool, to share: Double, on runner: FieldRunner, moves: @escaping @Sendable (Data) throws -> Data) async throws -> Data {
        let goal = UInt32((share * 1_000_000).rounded(.up))
        return try await watched { try await runner.correct(right, isFresh: isFresh, moves: moves) { try await self.next(after: $0, goal: goal) } }
    }

    /// So many steps of a flow, at most a hundred: what is missing is those still to do, and the goal is none.
    func flow(_ steps: Int, on runner: FlowRunner) async throws -> Data {
        try await watched { try await runner.run(steps) { try await self.next(after: $0, goal: 0) } }
    }

    private func watched(_ work: () async throws -> Data) async throws -> Data {
        try await withTaskCancellationHandler {
            do {
                return try await work()
            } catch FieldError.stopped(let reason) {
                // Its batch is gone, so there is nothing left to wait for.
                take(.failed)
                throw FieldError.stopped(reason)
            }
        } onCancel: {
            Task { @MainActor in self.take(.stopped) }
        }
    }

    private func next(after progress: FieldProgress, goal: UInt32) async throws -> Int {
        time += progress.time
        steps += progress.count
        let event: FieldEvent = if progress.count == 0 {
            .asked
        } else {
            .done(
                missing: progress.missing.isFinite ? UInt32(min(progress.missing * 1_000_000, 4e9)) : nil,
                microseconds: UInt32(min(max(progress.time, 0) * 1_000_000, 4e9)), goal: goal
            )
        }
        // Cancelled before it began: then nobody told the core.
        if progress.count == 0 { try Task.checkCancellation() }
        var effect = step(event)
        if effect == .none { effect = await withCheckedContinuation { waiting = $0 } }
        switch effect {
        case .run(let steps): return Int(steps)
        case .finish: return 0
        case .drop: throw CancellationError()
        case .giveUp, .none: throw FieldError.stuck
        }
    }

    private func take(_ event: FieldEvent) {
        let effect = step(event)
        guard effect != .none, let waiting else { return }
        self.waiting = nil
        waiting.resume(returning: effect)
    }

    private func step(_ event: FieldEvent) -> FieldEffect {
        let step = fieldRun(state: run, event: event)
        run = step.next
        return step.effect
    }
}
