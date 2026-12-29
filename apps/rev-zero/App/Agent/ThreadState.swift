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

    /// For the models.
    nonisolated var name: String {
        switch self {
        case .waitingOnYou: "asks_person"
        case .working: "working"
        case .idle: "idle"
        case .resolved: "closed"
        }
    }
}

extension SessionMark {
    /// What it means, for VoiceOver, and the heading over those that have it on the page of all sessions.
    var title: String {
        switch self {
        case .waiting: "Waiting on you"
        case .failed: "Did not work"
        case .working: "Working"
        case .paused: "Paused"
        case .open: "Not finished"
        case .done: "Done"
        case .resolved: "Resolved"
        }
    }

    /// From the one that needs the person first to the one nobody has to look at again.
    static let headings: [SessionMark] = [.waiting, .failed, .working, .paused, .open, .done, .resolved]
}

extension Team {
    /// Every thread there ever was, the newest first.
    var threads: [TeamMember] { members.filter { $0.role == .thread }.sorted { $0.changedAt > $1.changedAt } }

    func state(of member: TeamMember) -> ThreadState {
        // A worker is not spoken to again.
        if let aside = member.aside { return aside.isResolved || member.role != .thread ? .resolved : waits(member, aside.outcome) ? .waitingOnYou : .idle }
        guard let agent = agent(member.id), agent.phase == .resting else { return .working }
        return waits(member, agent.outcome) ? .waitingOnYou : .idle
    }

    /// The one mark that stands beside its name everywhere: the most unresolved of itself and its tasks. The core decides.
    func mark(of member: TeamMember) -> SessionMark {
        sessionMark(
            stands: stands(of: member), isMoving: isMoving,
            open: UInt32(member.tasks.count { $0.state == .open }), doing: UInt32(member.tasks.count { $0.state == .doing })
        )
    }

    /// How it stands by itself, whatever its tasks say.
    func stands(of member: TeamMember) -> SessionStands {
        let state = state(of: member)
        return switch member.aside?.outcome ?? agent(member.id)?.outcome {
        case _ where state == .waitingOnYou: .asks
        case _ where state == .working: .atWork
        // A worker that has finished is done, and nobody has to say so.
        case _ where state == .resolved && member.role == .thread: .resolved
        case .failed, .gaveUp, .declined: .failed
        case .stopped: .stopped
        case .done, .flawed, .asked, nil: .atRest
        }
    }

    /// Under which heading it stands, with everything it started.
    func group(of member: TeamMember) -> SessionMark {
        let inside = sessions(of: member.id).map(group).max { rank($0) < rank($1) }
        return sessionGroup(own: mark(of: member), inside: inside)
    }

    private func rank(_ mark: SessionMark) -> Int { -(SessionMark.headings.firstIndex(of: mark) ?? 0) }

    /// Whether it said something that the person has not seen.
    func hasNews(_ member: TeamMember) -> Bool {
        guard let last = member.chat.last(where: { $0.role != .person })?.at else { return false }
        return last > member.seenAt
    }

    /// Not while another agent has the question.
    private func waits(_ member: TeamMember, _ outcome: Outcome) -> Bool { outcome == .asked && openQuestion(of: member)?.question?.isWithPerson != false }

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

    /// A session by any number it ever had.
    func session(numbered id: UInt32) -> TeamMember? {
        guard id != 0 else { return nil }
        return member(id) ?? members.first { $0.former.contains(id) }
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
            if let open = openQuestion(of: member) { return open.question?.isWithPerson == false ? "Asked “\(open.question?.agent ?? "another \(word.one)")”" : open.text }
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
        return others.count == 1 ? "Waiting for “\(others[0].title)”" : "Waiting for \(word.count(others.count))"
    }

    /// Without the marks that a model writes for bold words and headings.
    private static func firstLine(of text: String) -> String {
        let line = (text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text).withoutSessionLinks
        return line.replacing(/[*`#]/, with: "").trimmingCharacters(in: .whitespaces)
    }
}
