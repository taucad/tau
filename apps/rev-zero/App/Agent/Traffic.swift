import Foundation
import RevZeroCore

/// What went between one conversation and the others for one answer, by the way it went.
///
/// Sessions stand below the one that started them. One that was started has its name on an arc under the answer, and those
/// the answer rests on are on an arc over it, each session only once. Everything else that passed is summed up in a line.
/// The core has the table (`passed_place`).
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
    /// `id` is the session whose conversation it is, `0` the project's own.
    func traffic(_ passed: [Passed]?, of id: UInt32) -> Traffic {
        var traffic = Traffic()
        for item in passed ?? [] {
            let isSame: (Passed) -> Bool = { [self] in number($0.other) == number(item.other) }
            switch passedPlace(kind: item.kind.inCore, isSent: item.isSent, isBelow: isBelow(item, id)) {
            case .started: if !traffic.started.contains(where: isSame) { traffic.started.append(item) }
            case .source: if !traffic.from.contains(where: isSame) { traffic.from.append(item) }
            case .summed: traffic.beside.append(item)
            }
        }
        let started = Set(traffic.started.map { number($0.other) })
        traffic.from.removeAll { started.contains(number($0.other)) }
        return traffic
    }

    /// The same for an answer that says something. It rests on what came in for it, also `earlier`, when nothing was said
    /// about that, and on the sessions it names. They all stand over it together, but for those it started, which stand under
    /// it. One that only names those it has just written to rests on nothing yet.
    func traffic(_ passed: [Passed]?, of id: UInt32, saying words: String, after earlier: [Passed]) -> Traffic {
        var traffic = traffic(passed, of: id)
        let heard = traffic.from + self.traffic(earlier.filter { !$0.isSent }, of: id).from
        let above = once(heard + named(in: words, of: id, isReport: !heard.isEmpty))
        let sent = Set((passed ?? []).filter(\.isSent).map { number($0.other) })
        guard !heard.isEmpty || above.contains(where: { !sent.contains(number($0.other)) }) else { return traffic }
        let started = Set(traffic.started.map { number($0.other) })
        traffic.from = above.filter { !started.contains(number($0.other)) }
        return traffic
    }

    /// The sessions below that an answer names with a link. A model may forget the links, so in the answer to a report
    /// their titles count too.
    private func named(in words: String, of id: UInt32, isReport: Bool) -> [Passed] {
        let links = words.utf8.contains(UInt8(ascii: "#")) ? words.matches(of: /\]\(#(\d+)\)/).compactMap { UInt32($0.output.1) } : []
        let found = links.isEmpty && isReport ? members.filter { words.hasWords($0.title) } : links.compactMap { session(numbered: $0) }
        return found.map { Passed(kind: .report, isSent: false, other: $0.id, title: $0.title, at: nil) }.filter { isBelow($0, id) }
    }

    /// What came in for each answer before it, since the last time something was said. What came in after the last answer is
    /// under `TalkPart.live`.
    func heard(in chat: [ChatEntry]) -> [ChatEntry.ID: [Passed]] {
        var (rows, open) = ([ChatEntry.ID: [Passed]](), [Passed]())
        // The card of a question names its session itself, and is no answer that rests on others.
        for entry in chat where entry.asks == nil {
            if entry.role == .person { open += entry.work?.passed ?? [] } else if !open.isEmpty { (rows[entry.id], open) = (open, []) }
        }
        rows[TalkPart.live] = open
        return rows
    }

    /// Each session once, by the first thing that passed.
    func once(_ passed: [Passed]) -> [Passed] {
        var seen: Set<UInt32> = []
        return passed.filter { seen.insert(number($0.other)).inserted }
    }

    /// What is written down in a session as said to it by another one.
    func passed(_ entry: ChatEntry, isTask: Bool) -> Passed? {
        guard entry.role == .person, let other = entry.author.flatMap({ UInt32($0) }) else { return nil }
        return Passed(id: entry.id, kind: isTask ? .task : .words, isSent: false, other: other, title: session(numbered: other)?.title ?? "", text: entry.text, at: entry.at)
    }

    /// The sessions of a conversation from before the app wrote down what was passed, by the last thing that was said about
    /// the request each was started for.
    func unnamed(in chat: [ChatEntry], and log: WorkLog?, of id: UInt32) -> [ChatEntry.ID: [Passed]] {
        let named = Set((chat.compactMap(\.work) + [log].compactMap(\.self)).flatMap { $0.passed ?? [] }.map { number($0.other) })
        var (rows, waiting) = ([ChatEntry.ID: [Passed]](), sessions(of: id).filter { !named.contains($0.id) })
        guard !waiting.isEmpty else { return [:] }
        var request: ChatEntry.ID?
        for (place, entry) in chat.enumerated() {
            if entry.role == .person { request = entry.id }
            let isLast = place == chat.count - 1
            guard isLast || chat[place + 1].role == .person else { continue }
            let its = waiting.filter { $0.request == request || $0.request == nil || isLast }
            if !its.isEmpty { rows[entry.id] = its.map { Passed(kind: .task, isSent: true, other: $0.id, title: $0.title, at: nil) } }
            waiting.removeAll { member in its.contains { $0 === member } }
        }
        return rows
    }

    /// The number it has now.
    private func number(_ id: UInt32) -> UInt32 { session(numbered: id)?.id ?? id }

    private func isBelow(_ item: Passed, _ id: UInt32) -> Bool {
        guard item.other != 0 else { return false }
        // Everything is below the project's own conversation, also what is gone.
        return id == 0 || session(numbered: item.other)?.starter == id
    }
}

private extension Passed.Kind {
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

nonisolated extension String {
    /// The assistant names a session as a link to its number, `[Lid](#3)`. Where nothing can be tapped, its name is left.
    var withoutSessionLinks: String { replacing(/\[([^\]]+)\]\(#\d+\)/) { String($0.output.1) } }

    /// Whether `title` stands in it as words of its own, written the same way.
    fileprivate func hasWords(_ title: String) -> Bool {
        !title.isEmpty && ranges(of: title).contains { place in
            let (before, after) = (self[..<place.lowerBound].last, self[place.upperBound...].first)
            return ![before, after].contains { $0?.isLetter == true || $0?.isNumber == true }
        }
    }
}
