import Foundation
import RevZeroCore

/// Where a session stands, as the person sees it. It is read from the tree while the thread has a seat, and from what is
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
        // A worker is not spoken to again.
        if let aside = member.aside { return aside.isResolved || member.role != .thread ? .resolved : aside.outcome == .asked ? .waitingOnYou : .idle }
        guard let agent = agent(member.id), agent.phase == .resting else { return .working }
        return agent.outcome == .asked ? .waitingOnYou : .idle
    }

    /// Whether it gets on at this moment, and does not stand still with everything else.
    func isMoving(_ member: TeamMember) -> Bool { isMoving && isAtWork(member.id) }

    /// The sessions that one of them started, the oldest first. `0` is the project's own conversation, which also has those
    /// whose starter is gone for good.
    func sessions(of id: UInt32) -> [TeamMember] {
        members.filter { $0.id != 0 && ($0.starter == id || id == 0 && member($0.starter) == nil) }.sorted { $0.id < $1.id }
    }

    /// From the project's own conversation down to this one.
    func path(to member: TeamMember) -> [TeamMember] {
        var path = [member]
        while let first = path.first, first.starter != 0, let above = self.member(first.starter), !path.contains(where: { $0 === above }) { path.insert(above, at: 0) }
        return path
    }

    /// Whether it, or one it started, is at work or waits for the person.
    func isLive(_ member: TeamMember) -> Bool {
        [.working, .waitingOnYou].contains(state(of: member)) || sessions(of: member.id).contains(where: isLive)
    }

    /// The sessions that each request of a conversation was shared out to, by the last thing that was said about it.
    func branches(of id: UInt32, in chat: [ChatEntry]) -> [ChatEntry.ID: [TeamMember]] {
        var (branches, waiting) = ([ChatEntry.ID: [TeamMember]](), sessions(of: id))
        guard !waiting.isEmpty else { return [:] }
        var request: ChatEntry.ID?
        for (place, entry) in chat.enumerated() {
            if entry.role == .person { request = entry.id }
            let isLast = place == chat.count - 1
            guard isLast || chat[place + 1].role == .person else { continue }
            // The request that began a project is written down after its sessions were started. What belongs to no request
            // any more stands at the end.
            let its = waiting.filter { $0.request == request || $0.request == nil || isLast }
            if !its.isEmpty { branches[entry.id] = its }
            waiting.removeAll { member in its.contains { $0 === member } }
        }
        return branches
    }

    /// One line about a session: how far its tasks are, and what it does or did.
    func line(about member: TeamMember) -> String {
        let status = status(of: member)
        guard !member.tasks.isEmpty, state(of: member) != .waitingOnYou else { return status }
        return "\(member.tasks.count { $0.state == .done }) of \(member.tasks.count) tasks · \(status)"
    }

    /// What it does or did.
    func status(of member: TeamMember) -> String {
        guard state(of: member) == .working else {
            if state(of: member) == .waitingOnYou, let question = member.chat.last(where: { $0.role == .assistant }) { return question.text }
            return switch member.aside?.outcome ?? agent(member.id)?.outcome {
            case .flawed: "Done, but one thing is not right"
            case .gaveUp: "Could not get it right"
            case .failed: "Got no answer from its model"
            case .declined: "Declined the task"
            case .stopped: "Stopped"
            case .done, .asked, nil: member.chat.last { $0.role == .assistant }.map { Self.firstLine(of: $0.text) } ?? "Done"
            }
        }
        guard isMoving else { return "Paused" }
        return switch agent(member.id)?.phase {
        case .waiting: waiting(member)
        case .backoff: "Trying again"
        default: member.progress.isEmpty ? "Thinking" : member.progress
        }
    }

    private func waiting(_ member: TeamMember) -> String {
        let others = sessions(of: member.id).filter { isAtWork($0.id) }
        return others.count == 1 ? "Waiting for “\(others[0].title)”" : "Waiting for \(others.count) sessions"
    }

    /// Without the marks that a model writes for bold words and headings.
    private static func firstLine(of text: String) -> String {
        let line = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text
        return line.replacing(/[*`#]/, with: "").trimmingCharacters(in: .whitespaces)
    }
}
