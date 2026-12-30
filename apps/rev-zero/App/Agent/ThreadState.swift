import Foundation
import RevZeroCore

extension ThreadState {
    nonisolated static let allCases: [ThreadState] = [.waitingOnYou, .working, .idle, .resolved]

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

    /// The core decides (`thread_state`).
    func state(of member: TeamMember) -> ThreadState {
        threadState(isThread: member.role == .thread, seat: seat(of: member), hasOther: isWithOther(member))
    }

    private func seat(of member: TeamMember) -> SessionSeat {
        if let aside = member.aside { return .left(outcome: aside.outcome, isResolved: aside.isResolved) }
        return agent(member.id).map { .taken(phase: $0.phase, outcome: $0.outcome) } ?? .unknown
    }

    /// Whether another agent has its question.
    private func isWithOther(_ member: TeamMember) -> Bool { openQuestion(of: member)?.question?.isWithPerson == false }

    /// The one mark that stands beside its name everywhere: the most unresolved of itself and its tasks. The core decides.
    func mark(of member: TeamMember) -> SessionMark {
        sessionMark(
            stands: stands(of: member), isMoving: isMoving,
            open: UInt32(member.tasks.count { $0.state == .open }), doing: UInt32(member.tasks.count { $0.state == .doing })
        )
    }

    /// How it stands by itself, whatever its tasks say.
    func stands(of member: TeamMember) -> SessionStands {
        sessionStands(isThread: member.role == .thread, seat: seat(of: member), hasOther: isWithOther(member))
    }

    /// Under which heading it stands, with everything it started.
    func group(of member: TeamMember) -> SessionMark {
        sessionGroup(own: mark(of: member), inside: mostUnresolved(marks: sessions(of: member.id).map(group)))
    }

    /// Whether it said something that the person has not seen.
    func hasNews(_ member: TeamMember) -> Bool {
        guard let last = member.chat.last(where: { $0.role != .person })?.at else { return false }
        return last > member.seenAt
    }

    /// Whether it gets on at this moment, and does not stand still with everything else.
    func isMoving(_ member: TeamMember) -> Bool { isMoving && isAtWork(member.id) }

    /// The sessions that one of them started, the oldest first. `0` is the project's own conversation, which also has those
    /// whose starter is gone for good.
    func sessions(of id: UInt32) -> [TeamMember] {
        let here = Set(members.map(\.id))
        return members.filter { sessionUnder(id: $0.id, starter: $0.starter, isStarterHere: here.contains($0.starter), of: id) }.sorted { $0.id < $1.id }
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

    /// What it does or did. The core decides what the line says.
    func status(of member: TeamMember) -> String {
        let (open, answer) = (openQuestion(of: member), member.chat.last { $0.role == .assistant }?.text)
        let says = sessionSays(
            isThread: member.role == .thread, seat: seat(of: member), question: open?.question?.isWithPerson, isMoving: isMoving, hasAnswer: answer != nil
        )
        return switch says {
        case .question: open?.text ?? ""
        case .askedOther: "Asked “\(open?.question?.agent ?? "another \(word.one)")”"
        case .lastWords: answer ?? ""
        case .waitsOnPerson: ThreadState.waitingOnYou.title
        case .flawed: "Done, but one thing is not right"
        case .gaveUp: "Could not get it right"
        case .noAnswer: "Got no answer from its model"
        case .declined: "Declined the task"
        case .stopped: "Stopped"
        case .firstLine: answer.map(Self.firstLine) ?? "Done"
        case .done: "Done"
        case .paused: "Paused"
        case .waitsForOthers: waiting(member)
        case .triesAgain: "Trying again"
        case .progress: member.progress.isEmpty ? "Thinking" : member.progress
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
