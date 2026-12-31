import Foundation
import RevZeroCore

/// What went between one conversation and the others for one answer, by the way it went.
///
/// Sessions stand below the one that started them. Those that were started have their names on an arc over the answer
/// that tells of them, with those the answer rests on, each session only once. Everything else that passed is summed up in a line.
/// The core says which is which (`traffic`).
struct Traffic {
    /// Came from sessions below, each once.
    var from: [Passed] = []
    /// Were started, each once. They stay here when they have answered since.
    var started: [Passed] = []
    /// Everything else, in its order.
    var beside: [Passed] = []

    var isEmpty: Bool { from.isEmpty && started.isEmpty && beside.isEmpty }
}

extension Team {
    /// `id` is the session whose conversation it is, `0` the project's own. `words` is an answer that says something, and
    /// `earlier` came in before it, when nothing was said about that.
    func traffic(_ passed: [Passed]?, of id: UInt32, saying words: String? = nil, after earlier: [Passed] = []) -> Traffic {
        let passed = passed ?? []
        let answer = words.map { AnswerFact(words: $0, earlier: earlier.map(\.fact)) }
        let places = RevZeroCore.traffic(passed: passed.map(\.fact), sessions: facts, of: id, answer: answer)
        return Traffic(
            from: places.from.compactMap { source in
                switch source {
                case .passed(let place): passed[Int(place)]
                case .earlier(let place): earlier[Int(place)]
                case .named(let number): member(number).map { Passed(kind: .report, isSent: false, other: $0.id, title: $0.title, at: nil) }
                }
            },
            started: places.started.map { passed[Int($0)] }, beside: places.beside.map { passed[Int($0)] }
        )
    }

    /// What the core needs to know of the sessions, to tell what passed between them.
    var facts: [SessionFact] { members.map { SessionFact(number: $0.id, former: $0.former, starter: $0.starter, title: $0.title) } }

    /// What came in for each answer before it, since the last time something was said. What came in after the last answer is
    /// under `TalkPart.live`.
    func heard(in chat: [ChatEntry]) -> [ChatEntry.ID: [Passed]] {
        var rows: [ChatEntry.ID: [Passed]] = [:]
        for (entry, answer) in zip(chat, heardPlaces(turns: chat.map(\.turn))) where entry.turn == .asks {
            guard let passed = entry.work?.passed else { continue }
            rows[answer.map { chat[Int($0)].id } ?? TalkPart.live, default: []] += passed
        }
        return rows
    }

    /// Each session once, by the first thing that passed.
    func once(_ passed: [Passed]) -> [Passed] { passedOnce(passed: passed.map(\.fact), sessions: facts).map { passed[Int($0)] } }

    /// What is written down in a session as said to it by another one.
    func passed(_ entry: ChatEntry, isTask: Bool) -> Passed? {
        guard entry.role == .person, let other = entry.author.flatMap({ UInt32($0) }) else { return nil }
        return Passed(id: entry.id, kind: isTask ? .task : .words, isSent: false, other: other, title: session(numbered: other)?.title ?? "", text: entry.text, at: entry.at)
    }

    /// The sessions of a conversation from before the app wrote down what was passed, by the last thing that was said about
    /// the request each was started for.
    func unnamed(in chat: [ChatEntry], and log: WorkLog?, of id: UInt32) -> [ChatEntry.ID: [Passed]] {
        let named = Set((chat.compactMap(\.work) + [log].compactMap(\.self)).flatMap { $0.passed ?? [] }.map { number($0.other) })
        let waiting = sessions(of: id).filter { !named.contains($0.id) }
        guard !waiting.isEmpty else { return [:] }
        let started = waiting.map { member -> StartedFor in
            guard let request = member.request else { return .unknown }
            return chat.lastIndex { $0.id == request }.map { .message(place: UInt32($0)) } ?? .gone
        }
        var rows: [ChatEntry.ID: [Passed]] = [:]
        for (member, place) in zip(waiting, unnamedPlaces(turns: chat.map(\.turn), sessions: started)) {
            guard let place else { continue }
            rows[chat[Int(place)].id, default: []].append(Passed(kind: .task, isSent: true, other: member.id, title: member.title, at: nil))
        }
        return rows
    }

    /// The number it has now.
    private func number(_ id: UInt32) -> UInt32 { session(numbered: id)?.id ?? id }
}

private nonisolated extension ChatEntry {
    var turn: TalkTurn { asks != nil ? .card : role == .person ? .asks : .answers }
}

private nonisolated extension Passed.Kind {
    var inCore: PassedKind {
        switch self {
        case .task: .task
        case .words: .words
        case .report: .report
        case .question: .question
        case .stop: .stop
        case .resolve: .resolve
        case .lost: .lost
        }
    }
}

nonisolated extension Passed {
    var fact: PassedFact { PassedFact(kind: kind.inCore, isSent: isSent, other: other, title: title) }
}

nonisolated extension String {
    /// The assistant names a session as a link to its number, `[Lid](#3)`. Where nothing can be tapped, its name is left.
    var withoutSessionLinks: String { RevZeroCore.withoutSessionLinks(words: self) }
}
