import Foundation
import RevZeroCore

/// One thing that stands in a conversation. A conversation is one list of these, whoever has it, so that the core's
/// `space` can say how far each stands from the one above.
nonisolated struct TalkPart: Identifiable {
    enum Content {
        case words(ChatEntry)
        /// A question, in the conversation with this number.
        case question(ChatEntry, UInt32)
        /// An answer that is still being given.
        case answer(Writer)
        /// The pictures that went with a message, by name.
        case pictures([UUID])
        /// How many did, in a message from before they were kept.
        case pictureCount(Int)
        /// The sessions a message came from or went to.
        case sessions([Passed], ArcRow.Side)
        /// The sessions that were started, each with its name. Over an answer its `sources` stand on the same arc.
        case started([Passed], sources: [Passed], ArcRow.Side)
        /// Where the person wrote a message that an agent passed on to here.
        case forwarded(Forwarded)
        /// What passed between sessions, in one line.
        case messages([Passed])
        /// The same on an arc under the message that sent them.
        case sent([Passed])
        case work(WorkLog)
        /// The list of tasks of a session, which stands so.
        case tasks([SessionTask], ThreadStands)
        case note(String)
        /// What became of the work here, which nothing else says.
        case state(String)
        /// What went wrong, once its card was put away over the bar.
        case matter(Matter)
        /// What goes on. The screen says it in its own way.
        case now
        case waiting(FollowUp)
    }

    /// Where it stands in its message is no number, which would change when something comes before it.
    struct ID: Hashable {
        let message: UUID
        let place: TalkPlace
    }

    /// What came in for the answer that is being given is kept under this.
    static let live = UUID()
    /// The lines that the app itself puts at the start and at the end have no message.
    static let start = UUID()
    static let end = UUID()
    static let queue = UUID()
    static let trouble = UUID()

    let id: ID
    let content: Content
    /// It stands at the person's side.
    var isPersons = false
    /// It belongs to the answer that is being given.
    var isLive = false
    /// What wrote an answer that is over, while its words may still come on the screen.
    var writer: Writer?

    var piece: TalkPiece {
        switch content {
        case .words, .answer, .pictures, .pictureCount, .waiting: isPersons ? .person : .answer
        case .sessions, .started, .forwarded, .sent: .sessions
        case .messages, .work, .note, .state: .line
        case .now, .question, .tasks, .matter: .card
        }
    }

    /// An answer in words, whether it is still being given or a message already. The screen shows both as one thing.
    var said: (entry: ChatEntry?, writer: Writer?)? {
        switch content {
        case .answer(let writer): (nil, writer)
        case .words(let entry) where entry.role == .assistant: (entry, writer)
        default: nil
        }
    }

    /// Which line of the app's own it is, for the core's `line_form`. Nothing for what somebody said, showed or asked, and for
    /// the names of sessions. A new kind of part has to be put on one side or the other here.
    var line: TalkLine? {
        switch content {
        case .messages, .sent: .messages
        case .work: .work
        case .now: .now
        case .note: .note
        case .state: .state
        case .words, .matter, .question, .answer, .pictures, .pictureCount, .sessions, .started, .forwarded, .tasks, .waiting: nil
        }
    }

    /// The room between two of them.
    static func space(_ above: TalkPart, _ below: TalkPart) -> CGFloat {
        CGFloat(RevZeroCore.space(above: above.piece, below: below.piece, isOneMessage: above.id.message == below.id.message))
    }
}

private extension Traffic {
    /// Everything that stands over an answer: what it rests on, then the sessions that were started, nearest to the words
    /// that tell of them.
    var above: TalkPart.Content? {
        guard started.isEmpty else { return .started(started, sources: from, .above) }
        return from.isEmpty ? nil : .sessions(from, .above)
    }
}

extension [ChatEntry] {
    /// An older app wrote into the conversation what went wrong. It is over once something follows it.
    var withoutOldProblems: [ChatEntry] {
        enumerated().filter { place, entry in
            !isOverWith(isProblem: entry.role == .problem, isFollowed: place < count - 1)
        }
        .map(\.element)
    }
}

extension [TalkPart] {
    /// Everything about one message. The core says what stands there and in which order (`message_places`).
    /// `heard` came in before it, and nothing was said about it. `tasks` are those of the session, when they last changed in this turn.
    /// `pen` is what writes in this conversation.
    static func message(_ entry: ChatEntry, by pen: Pen, in team: Team?, place: UInt32, unnamed: [Passed]?, heard: [Passed]?, tasks: [SessionTask] = [], standing: ThreadStands = .open(status: .idle)) -> [TalkPart] {
        if entry.modelLine != nil { return [TalkPart(id: .init(message: entry.id, place: .note), content: .state(entry.text))] }
        // What another session said is not said to the person.
        let told = team?.passed(entry, isTask: false)
        let voice: TalkVoice = told != nil ? .session : entry.role == .person ? .person : .answer
        let passed = (entry.work?.passed ?? []) + (told == nil ? unnamed ?? [] : [])
        let traffic = (voice != .answer || entry.asks != nil ? team?.traffic(passed, of: place) : team?.traffic(passed, of: place, saying: entry.text, after: heard ?? [])) ?? Traffic()
        let writer = pen.writer(of: entry.id)
        let work = entry.work.flatMap { $0.steps.isEmpty ? nil : $0 }
        let facts = MessageFacts(
            voice: voice, hasPictures: entry.shown != nil || entry.pictures != nil, isOnCard: entry.answers != nil, isForwarded: entry.forwarded != nil,
            hasWork: work != nil, hasTasks: !tasks.isEmpty, hasSources: !traffic.from.isEmpty, hasStarted: !traffic.started.isEmpty, hasOthers: !traffic.beside.isEmpty,
            isWritten: writer?.isWritten == true
        )
        let parts = messagePlaces(facts: facts).compactMap { stands -> TalkPart? in
            let content: TalkPart.Content? =
                switch stands {
                case .pictures: entry.shown.map(TalkPart.Content.pictures) ?? entry.pictures.map(TalkPart.Content.pictureCount)
                case .words: voice == .answer && (entry.question != nil || entry.asks != nil) ? .question(entry, place) : .words(entry)
                case .origin: entry.forwarded.map(TalkPart.Content.forwarded)
                case .above: traffic.above
                case .below: .sessions(traffic.from, .below)
                case .started: .started(traffic.started, sources: [], .below)
                case .workBefore, .workAfter: work.map(TalkPart.Content.work)
                case .messages: .messages([told].compactMap(\.self) + traffic.beside)
                case .tasks: .tasks(tasks, standing)
                case .note, .now: nil
                }
            // Its work, its tasks and what else passed are not the person's, whoever asked for them.
            let isPersons = voice == .person && ![.workAfter, .tasks, .messages].contains(stands)
            return content.map { TalkPart(id: .init(message: entry.id, place: stands), content: $0, isPersons: isPersons, writer: stands == .words ? writer : nil) }
        }
        return parts + (entry.interrupted == true ? [TalkPart(id: .init(message: entry.id, place: .note), content: .state("Interrupted"))] : [])
    }

    /// What goes on now, under what was said before (`live_places`). `isWorking` is false when there is nothing to say of it.
    /// `passed` and what was `heard` before are what the answer rests on and tells of.
    mutating func add(_ pen: Pen, in team: Team?, place: UInt32, passed: [Passed]?, heard: [Passed]?, isWorking: Bool, tasks: [SessionTask] = [], standing: ThreadStands = .open(status: .working)) {
        let writer = pen.now
        // Only an answer that can name sessions is read again with each of its words.
        let isTold = writer.hasWords && team != nil && !((passed ?? []).isEmpty && (heard ?? []).isEmpty)
        let traffic = (isTold ? team?.traffic(passed, of: place, saying: writer.words, after: heard ?? []) : team?.traffic(passed, of: place)) ?? Traffic()
        let asked = last.flatMap { $0.isPersons ? $0.id.message : nil }
        let facts = LiveFacts(
            hasWords: writer.hasWords, isWritten: writer.isWritten, isWorking: isWorking, isAsked: asked != nil, hasSources: !traffic.from.isEmpty, hasStarted: !traffic.started.isEmpty,
            hasOthers: !traffic.beside.isEmpty, hasTasks: !tasks.isEmpty
        )
        self += livePlaces(facts: facts).compactMap { stands in
            let content: TalkPart.Content? =
                switch stands {
                case .above: traffic.above
                case .words: .answer(writer)
                case .below: .sessions(traffic.from, .below)
                case .started: .started(traffic.started, sources: [], .below)
                case .messages: .messages(traffic.beside)
                case .tasks: .tasks(tasks, standing)
                case .now: .now
                case .note, .pictures, .workBefore, .origin, .workAfter: nil
                }
            // Nothing is said yet, so these hang on what was asked.
            let its = [.below, .started].contains(stands) ? asked : nil
            // It has the number that its message will have, so that nothing comes anew when it is over.
            return content.map { TalkPart(id: .init(message: its ?? writer.id, place: stands), content: $0, isPersons: its != nil, isLive: its == nil) }
        }
    }

    /// As they stand on the screen (`talk_rows`): without the lines that have no place in this conversation, with what passed
    /// one after the other in one line, and with what was sent on an arc under its message. `isLed` when sessions share its work.
    func rows(isLed: Bool) -> [TalkPart] {
        var message: UInt32 = 0
        let facts = enumerated().map { place, part in
            if place > 0, self[place - 1].id.message != part.id.message { message += 1 }
            return TalkFact(
                piece: part.piece, line: part.line, message: message, isLive: part.isLive, isPersons: part.isPersons,
                allSent: part.passed?.allSatisfy(\.isSent) == true, isPassed: part.passed != nil
            )
        }
        var above: TalkPart?
        return talkRows(parts: facts, isLed: isLed).map { row in
            let its = row.parts.map { self[Int($0)] }
            let passed = its.flatMap { $0.passed ?? [] }
            var part = its[0]
            if row.hangs, let above {
                part = TalkPart(id: .init(message: above.id.message, place: part.id.place), content: .sent(passed), isPersons: above.isPersons)
            } else if its.count > 1 {
                part = TalkPart(id: part.id, content: .messages(passed))
            }
            above = its[0]
            return part
        }
    }
}

private extension TalkPart {
    /// What passed between sessions, when that is all it is.
    var passed: [Passed]? { if case .messages(let passed) = content { passed } else { nil } }
}
