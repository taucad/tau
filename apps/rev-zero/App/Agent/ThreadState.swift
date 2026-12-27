import Foundation
import RevZeroCore

/// Where a thread stands, as the person sees it. It is read from the tree while the thread has a seat, and from what is
/// kept of it afterwards.
enum ThreadState: CaseIterable {
    case waitingOnYou, working, idle, resolved

    var title: String {
        switch self {
        case .waitingOnYou: "Waiting on you"
        case .working: "Working"
        case .idle: "Idle"
        case .resolved: "Resolved"
        }
    }

    var symbol: String {
        switch self {
        case .waitingOnYou: "questionmark.bubble"
        case .working: "ellipsis"
        case .idle: "text.bubble"
        case .resolved: "checkmark.circle"
        }
    }
}

extension Team {
    /// Every thread there ever was, the newest first.
    var threads: [TeamMember] { members.filter { $0.role == .thread }.sorted { $0.changedAt > $1.changedAt } }

    func state(of member: TeamMember) -> ThreadState {
        if let aside = member.aside { return aside.isResolved ? .resolved : aside.outcome == .asked ? .waitingOnYou : .idle }
        guard let agent = agent(member.id), agent.phase == .resting else { return .working }
        return agent.outcome == .asked ? .waitingOnYou : .idle
    }

    /// Whether it gets on at this moment, and does not stand still with everything else.
    func isMoving(_ member: TeamMember) -> Bool { tree.phase == .running && isAtWork(member.id) }

    /// One line about a thread. Its workers are not named: they are no business of the person's.
    func line(about member: TeamMember) -> String {
        guard state(of: member) == .working else {
            if state(of: member) == .waitingOnYou, let question = member.chat.last(where: { $0.role == .assistant }) { return question.text }
            return switch member.aside?.outcome ?? agent(member.id)?.outcome {
            case .flawed: "Done, but one thing is not right"
            case .gaveUp: "Could not get it right"
            case .failed: "Got no answer from its model"
            case .declined: "Declined the task"
            case .stopped: "Stopped"
            case .done, .asked, nil: "Done"
            }
        }
        guard tree.phase == .running else { return "Paused" }
        return switch agent(member.id)?.phase {
        case .waiting: "Waiting for its workers"
        case .backoff: "Trying again"
        default: member.progress.isEmpty ? "Thinking" : member.progress
        }
    }
}
