import AppKit

/// Why a request ended while the app was put away.
nonisolated enum AwayError: LocalizedError {
    case stopped

    var errorDescription: String? { "Rev0 closed while this was at work. What was done so far is kept." }
}

/// Lets requests go on while the person is in another app. A Mac suspends nobody, so all it needs is that the system does
/// not slow the app down or go to sleep meanwhile.
final class AwayWork {
    let isAway = false
    let departures = 0
    private var workers: Set<ObjectIdentifier> = []
    private var activity: (any NSObjectProtocol)?

    func left() {}
    func returned() {}
    func untilBack() async throws {}
    func say(_ words: String) {}

    func begin(for worker: AnyObject, onEnd: @escaping () async -> Void) {
        workers.insert(ObjectIdentifier(worker))
        guard activity == nil else { return }
        activity = ProcessInfo.processInfo.beginActivity(options: .userInitiated, reason: "A request is under way")
    }

    func end(for worker: AnyObject, succeeded: Bool) {
        workers.remove(ObjectIdentifier(worker))
        guard workers.isEmpty, let activity else { return }
        ProcessInfo.processInfo.endActivity(activity)
        self.activity = nil
    }
}
