import BackgroundTasks
import Foundation
import os

/// Why a request ended while the person was in another app.
nonisolated enum AwayError: LocalizedError {
    case stopped

    var errorDescription: String? { "Rev0 was stopped while this was at work. What was done so far is kept." }
}

/// Lets requests go on while the person is in another app. One task of the system covers all that are under way.
///
/// iOS suspends an app a few seconds after it leaves the screen and cuts its connections. A continued-processing task
/// holds that off, and shows on the Lock Screen what is going on, with a way to stop it. The system may refuse the task or
/// end it early; `line_broke` in the core then decides how the request goes on.
final class AwayWork {
    /// Whether the app is off the screen.
    private(set) var isAway = false
    /// Counts how often it left.
    private(set) var departures = 0

    /// What `Info.plist` permits, with a name of its own for every task after it.
    private static let family = "com.taucad.revzero.request."
    private static let title = "Rev0 is working"
    /// Fine enough that a second still shows after an hour.
    private static let whole: Int64 = 1_000_000

    private var identifier: String?
    private var task: BGContinuedProcessingTask?
    private var ticking: Task<Void, Never>?
    private var words = "Thinking"
    /// How often the assistant was asked for this request: it says more about how far it is than any bar.
    private var steps = 0
    private var line: String { workers.count > 1 ? "\(workers.count) requests · \(words)" : "Step \(max(steps, 1)) · \(words)" }
    /// Whoever has a request under way, and what to do when the system ends the time.
    private var workers: [ObjectIdentifier: () async -> Void] = [:]
    /// Those that stopped before they were done.
    private var stopped: Set<ObjectIdentifier> = []
    private let log = Logger(subsystem: "com.taucad.revzero", category: "away")

    // MARK: - Where the person is

    func left() {
        isAway = true
        departures += 1
    }

    func returned() { isAway = false }

    /// Returns when the app is on the screen again. A suspended app does not run, so looking now and then costs nothing.
    func untilBack() async throws {
        while isAway { try await Task.sleep(for: .milliseconds(250)) }
    }

    // MARK: - The task

    /// Ask the system for time, while the app is still on the screen.
    /// - Parameter onEnd: The system, or the person on the Lock Screen, ended it while the app was away. The two cannot be
    ///   told apart. The app is suspended when this returns.
    func begin(for worker: AnyObject, onEnd: @escaping () async -> Void) {
        steps += 1
        workers[ObjectIdentifier(worker)] = onEnd
        stopped.remove(ObjectIdentifier(worker))
        task?.updateTitle(Self.title, subtitle: line)
        guard identifier == nil, !isAway else { return }
        let identifier = Self.family + UUID().uuidString
        // The system wants a handler for each name and ends an app that registers one twice.
        let isRegistered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { [weak self] task in
            MainActor.assumeIsolated {
                guard let self, let continued = task as? BGContinuedProcessingTask, self.identifier == identifier else {
                    // The request was quicker than the system.
                    return task.setTaskCompleted(success: true)
                }
                self.run(continued)
            }
        }
        guard isRegistered else { return log.error("A task for the background is not permitted") }
        do {
            try BGTaskScheduler.shared.submit(BGContinuedProcessingTaskRequest(identifier: identifier, title: Self.title, subtitle: line))
            self.identifier = identifier
        } catch {
            // The request goes on as long as the app is on the screen, and is picked up again after that.
            log.notice("No time in the background: \(error, privacy: .public)")
        }
    }

    /// What is being done, for the Lock Screen.
    func say(_ words: String) {
        guard !words.isEmpty else { return }
        self.words = words
        task?.updateTitle(Self.title, subtitle: line)
    }

    /// A request is over, or cannot go on for now. The task ends with the last one.
    func end(for worker: AnyObject, succeeded: Bool) {
        let worker = ObjectIdentifier(worker)
        guard workers.removeValue(forKey: worker) != nil else { return }
        if !succeeded { stopped.insert(worker) }
        guard workers.isEmpty else {
            task?.updateTitle(Self.title, subtitle: line)
            return
        }
        finish(succeeded: stopped.isEmpty)
    }

    private func finish(succeeded: Bool) {
        ticking?.cancel()
        ticking = nil
        if let task {
            // The last thing it says is whether to come back now.
            if succeeded {
                task.updateTitle("Rev0 is done", subtitle: "Your answer is ready")
                task.progress.completedUnitCount = Self.whole
            } else {
                task.updateTitle("Rev0 was stopped", subtitle: "Open it to go on")
            }
            task.setTaskCompleted(success: succeeded)
        } else if let identifier {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
        }
        (task, identifier) = (nil, nil)
        workers = [:]
        stopped = []
        steps = 0
    }

    private func run(_ task: BGContinuedProcessingTask) {
        self.task = task
        task.updateTitle(Self.title, subtitle: line)
        task.expirationHandler = { @Sendable [weak self] in
            Task { @MainActor [weak self] in await self?.expire() }
        }
        task.progress.totalUnitCount = Self.whole
        // Nobody knows how long an answer takes, and the system ends a task that seems to stand still. So this is half way
        // after two minutes, and goes on ever more slowly.
        ticking = Task { [weak self] in
            var seconds: Int64 = 0
            while !Task.isCancelled {
                self?.task?.progress.completedUnitCount = Self.whole * seconds / (seconds + 120)
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
                seconds += 1
            }
        }
    }

    private func expire() async {
        // On the screen the request needs no task.
        if isAway { for onEnd in Array(workers.values) { await onEnd() } }
        finish(succeeded: false)
    }
}
