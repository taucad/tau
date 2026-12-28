import Foundation

/// What the person calls the agents that work beside the assistant: threads with Threads as the team, sessions with
/// Workers. One project uses one word everywhere, on the screens and in what the assistant says. No screen writes either
/// word by itself.
nonisolated enum TeamWord: String, Sendable {
    case thread, session

    /// Auto takes another team for each request. The word stays the same once a project has a thread.
    init(for choice: TeamChoice, hasThreads: Bool = false) {
        self = switch choice {
        case .threaded: .thread
        case .flat, .solo: .session
        case .auto: hasThreads ? .thread : .session
        }
    }

    /// "thread"
    var one: String { rawValue }
    /// "threads"
    var many: String { rawValue + "s" }
    /// "Thread"
    var title: String { rawValue.capitalized }
    /// "Threads"
    var titles: String { title + "s" }

    /// "2 threads"
    func count(_ number: Int) -> String { "\(number) \(number == 1 ? one : many)" }
}

extension Team {
    /// The word of this project.
    var word: TeamWord { TeamWord(for: choice, hasThreads: members.contains { $0.role == .thread }) }
}
