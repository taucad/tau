import Foundation
import Observation
import RevZeroCore

/// One agent as the app keeps it, beside the core's `Agent`, which knows only its number, its place and its state.
///
/// Like the assistant alone, it reads earlier turns as plain words and gets the model as it is now with each new turn. So
/// a thread that lives for weeks stays cheap, and nothing stale can be edited.
@Observable
final class TeamMember: Identifiable {
    /// The number of its seat. A thread that gets a seat again gets a new one, so nobody is shown it: see `number`.
    var id: UInt32
    /// The numbers it had before, which older messages name it by.
    var former: [UInt32] = []
    let role: AgentRole
    /// The number of the agent that started it.
    var starter: UInt32
    var title: String
    var pick: ModelPick
    /// The model and the effort that the one who started it named, or the person since, if any. They come before the project's own.
    var asked = TeamRecord.Asked()
    /// The number of the message or choice of the person's that its own model stands on.
    var askedSince: UInt64 = 0
    /// The model that the request under way was sent to. After a relaunch every request is void, so it is not saved.
    @ObservationIgnored var flight: String?
    /// What was said in it, for the person. The coordinator's words are the project's own conversation.
    var chat: [ChatEntry] = []
    /// What it says now, as it comes.
    @ObservationIgnored let pen = Pen()
    /// What it is doing, in a few words.
    var progress = ""
    /// What it has done in this turn.
    var log: WorkLog?
    /// Its own list of what there is to do.
    var tasks: [SessionTask] = []
    /// What was said last in the turn that last changed the tasks. `nil` while that turn goes on.
    var tasksPlace: ChatEntry.ID?
    /// Set while it has no seat.
    var aside: TeamRecord.Aside?
    /// The person wrote here while no seat was free, so their words wait.
    var isQueued = false
    /// How many messages and choices of the person's there were when it was last opened again.
    var reopenedSince: UInt64 = 0
    /// The one number of the thread that goes on with its work, once it is resolved.
    var replacedBy: UInt32?
    /// Whether the person has not seen how its last turn ended. `nil` in what an older app saved, until something happens.
    var hasNews: Bool?
    /// Why its last work did not end as it should, until it goes on.
    var trouble: AnswerFailure? { didSet { isFolded = false } }
    /// Its card left the place over the bar and stands in the conversation.
    var isFolded = false
    /// The coordinator told it, beside its other work, what became of words the person wrote here. Its report is no news.
    @ObservationIgnored var isToldAside = false
    /// Set when the person stopped it, until it goes on.
    var halt: TeamRecord.Halt?
    /// The person's request that a thread was started for. The conversation shows the thread under the answer to it.
    var request: ChatEntry.ID?
    /// The message its work goes on for, when that is a later one. The history of the scene says so.
    var cause: ChatEntry.ID?
    /// The view of the scene that it works in. The coordinator's is `AgentSession.view`, and an older app did not write it
    /// down: then it is the main one.
    var view: String?
    /// Set for a thread that makes its own version of the model, which nobody else changes.
    var variant: TeamRecord.Variant?
    /// What it changed and measured in its turns so far.
    @ObservationIgnored var recollection = Recollection()
    /// What the person has written to it and not sent. It waits here while they look at another session.
    var draft = Draft()
    /// When it was last started, spoken to or done.
    var changedAt = Date.now
    /// When the person last had it open.
    var seenAt = Date.now

    /// This turn as its model reads it. Empty before the first request of a turn.
    @ObservationIgnored var messages: [JSONValue] = []
    /// What arrived and no request carries yet: words, pictures and reports.
    var arrived: [Incoming] = []
    /// What the request under way carries, until an answer to it is taken.
    @ObservationIgnored var carried: [Incoming] = []
    /// The answer whose tools run now, and what they gave so far.
    @ObservationIgnored var answer: Reply?
    @ObservationIgnored var results: [String: ToolResult] = [:]
    @ObservationIgnored var running: [String: Task<ToolResult, Never>] = [:]
    /// What the last check found, until its model has read it.
    @ObservationIgnored var finding: ModelCheck?
    @ObservationIgnored var plain = ""
    /// The tests that ask less than when its turn began, for the person.
    @ObservationIgnored var eased = ""
    /// Somebody it started has changed the model in this turn.
    @ObservationIgnored var hasChangedBelow = false
    @ObservationIgnored var work = TurnWork(base: 0, seen: [:])
    /// The same as it was saved last. A project that is being closed has no page to ask any more.
    @ObservationIgnored private var known: Known?
    /// The last thing its model said in this turn.
    @ObservationIgnored var said = ""
    /// What the person was not told yet in this turn.
    @ObservationIgnored var lastWords = LastWords()
    /// What it has asked, until its turn ends.
    @ObservationIgnored var asking: Asking?
    /// Why its model did not answer, and which one that was.
    @ObservationIgnored var failure: (any Error)?
    @ObservationIgnored var unanswered: String?
    /// The model that gave its last answer.
    @ObservationIgnored var speaker: String?
    /// What the person gave the project, once it is read. It is sent before everything else and is not kept with the turn.
    @ObservationIgnored var added: [JSONValue]?

    init(id: UInt32, role: AgentRole, starter: UInt32, title: String, pick: ModelPick) {
        (self.id, self.role, self.starter, self.title, self.pick) = (id, role, starter, title, pick)
    }

    /// The number everybody knows it by: the one it was started with.
    var number: UInt32 { threadNumber(numbers: numbers) }
    var numbers: ThreadNumbers { ThreadNumbers(now: id, former: former) }

    /// The model it has since it started, where it has one of its own. In the app's files Auto is a word, and for the core it is an empty name.
    var ownChoice: ThreadChoice {
        get { ThreadChoice(chosen: asked.model.map { $0 == ModelCatalog.auto ? "" : $0 }, since: askedSince, flight: nil) }
        set { (asked.model, askedSince) = (newValue.chosen.map { $0.isEmpty ? ModelCatalog.auto : $0 }, newValue.since) }
    }

    /// What the person has written and not sent, for whoever gets it now.
    func takeDraft() -> Draft {
        defer { draft = Draft() }
        return draft
    }

    /// Something comes in for its next request.
    func receive(_ kind: Incoming.Kind, _ blocks: [JSONValue]) { if !blocks.isEmpty { arrived.append(Incoming(kind: kind, blocks: blocks)) } }
    func receive(_ kind: Incoming.Kind, _ words: String) { receive(kind, [["type": "text", "text": .string(words)]]) }

    /// A turn begins, or its work is over: what was its last turn is words from now on.
    func forget() {
        (messages, answer, results, running) = ([], nil, [:], [:])
        (finding, plain, eased, said, asking, failure, added) = (nil, "", "", "", nil, nil, nil)
        (unanswered, speaker) = (nil, nil)
        (work, known, lastWords) = (TurnWork(base: 0, seen: [:], own: work.own), nil, LastWords())
        hasChangedBelow = false
    }
}

/// Something that came in for an agent, as its model reads it.
nonisolated struct Incoming: Codable, Sendable {
    enum Kind: String, Codable, Sendable { case person, report, message, copy, question, task, app }

    var kind: Kind
    var blocks: [JSONValue]
}

/// A project's agents on disk: the core's tree with the topology it runs under, and what the app keeps of each agent.
/// It is one file, so that the two never disagree.
nonisolated struct TeamRecord: Codable, Sendable {
    struct Member: Codable, Sendable {
        var id: UInt32
        var role: AgentRole
        var starter: UInt32
        var title: String
        var model: String
        var effort: String
        var chat: [ChatEntry]
        var tasksPlace: ChatEntry.ID?
        var messages: [JSONValue]
        /// What waits for it in one piece, for an older app. This one reads `arrivals`.
        var arrived: [JSONValue]
        var calls: [ToolCall]
        var results: [String: JSONValue]
        var aside: Aside?
        var request: ChatEntry.ID?
        var changedAt: Date?
        var seenAt: Date?
        var log: WorkLog?
        var tasks: [SessionTask]?
        var former: [UInt32]?
        var asked: Asked?
        var halt: Halt?
        var view: String?
        var variant: Variant?
        var recollection: Recollection?
        /// What it has read of the model in the turn that goes on.
        var known: Known?
        var askedSince: UInt64?
        var reopenedSince: UInt64?
        var replacedBy: UInt32?
        var isQueued: Bool?
        var hasNews: Bool?
        var failure: AnswerFailure?
        var arrivals: Arrivals?
    }

    /// What waits for an agent, and what its request under way carries.
    struct Arrivals: Codable, Sendable {
        var arrived: [Incoming]
        var carried: [Incoming]
    }

    /// The idea that a thread has to itself. It is started with its first change, and again with the next one after it was
    /// used or put away.
    struct Variant: Codable, Sendable {
        var view: String?
    }

    /// The person stopped a session. Other agents leave it alone.
    enum Halt: String, Codable, Sendable {
        /// The person has said nothing since to the agent that started it.
        case fresh
        /// They have, and may have asked for more of its work.
        case past
    }

    /// What an agent named for one it started, or the person chose for it.
    struct Asked: Codable, Sendable {
        var model: String?
        var effort: String?
    }

    /// What is kept of an agent that has left its seat. A thread can be opened again as it was.
    struct Aside: Codable, Sendable {
        /// How its work ended.
        var outcome: Outcome
        /// Whether the agent that started it is still to hear of it.
        var reports: Bool
        /// The person or its starter is done with it. Otherwise it only made room.
        var isResolved: Bool
        /// It was the person who said so.
        var isByPerson: Bool?
        /// Nobody did: it was not used for a week.
        var isByTime: Bool?
        /// Whether its starter has heard how its last work ended.
        var heard: Bool?
        /// How much has arrived for it that it has not answered.
        var unread: UInt8?
    }

    var tree: Tree
    var topology: Topology
    var members: [Member]
    /// The project's memory. It is saved under the name it had first.
    var notes: [MemoryEntry]?
}

/// Something one agent learned that the others can use, and the agents after them.
nonisolated struct MemoryEntry: Codable, Hashable, Identifiable, Sendable {
    var title: String
    var text: String
    /// Who wrote it, as the person knows them.
    var author: String
    /// It never makes room for a newer one.
    var isKept: Bool?
    var id: String { title }
}

extension TeamMember {
    /// `now` is the view that it works in, if the project is still open.
    func record(in now: ModelPage.Reading?) -> TeamRecord.Member {
        if let now { known = work.known(in: now) }
        return TeamRecord.Member(
            id: id, role: role, starter: starter, title: title, model: pick.model, effort: pick.effort.rawValue, chat: chat, tasksPlace: tasksPlace,
            messages: messages, arrived: (carried + arrived).flatMap(\.blocks), calls: answer?.calls ?? [], results: results.mapValues(\.kept), aside: aside,
            request: request, changedAt: changedAt, seenAt: seenAt, log: log, tasks: tasks, former: former, asked: asked, halt: halt, view: view, variant: variant,
            recollection: recollection, known: known, askedSince: askedSince == 0 ? nil : askedSince, reopenedSince: reopenedSince == 0 ? nil : reopenedSince,
            replacedBy: replacedBy, isQueued: isQueued ? true : nil, hasNews: hasNews, failure: trouble,
            arrivals: arrived.isEmpty && carried.isEmpty ? nil : .init(arrived: arrived, carried: carried)
        )
    }

    convenience init(_ record: TeamRecord.Member) {
        self.init(
            id: record.id, role: record.role, starter: record.starter, title: record.title,
            pick: ModelPick(model: record.model, effort: Effort(rawValue: record.effort) ?? .medium)
        )
        chat = record.chat
        messages = record.messages
        if let arrivals = record.arrivals { (arrived, carried) = (arrivals.arrived, arrivals.carried) } else { receive(.app, record.arrived) }
        (askedSince, reopenedSince, replacedBy) = (record.askedSince ?? 0, record.reopenedSince ?? 0, record.replacedBy)
        (isQueued, hasNews, trouble) = (record.isQueued ?? false, record.hasNews, record.failure)
        aside = record.aside
        request = record.request
        changedAt = record.changedAt ?? .now
        seenAt = record.seenAt ?? .now
        log = record.log
        tasks = record.tasks ?? []
        // An older app did not write the place down.
        tasksPlace = record.tasksPlace ?? (record.log == nil ? record.chat.last?.id : nil)
        former = record.former ?? []
        asked = record.asked ?? .init()
        (halt, view, variant) = (record.halt, record.view, record.variant)
        recollection = record.recollection ?? .init()
        known = record.known
        work.wakes(knowing: known)
        guard !record.calls.isEmpty else { return }
        answer = Reply(calls: record.calls)
        // What was running when the app ended may have changed the model or not. The agent has to look.
        for call in record.calls {
            let kept = record.results[call.id]
            results[call.id] = kept.map { ToolResult(text: $0["text"]?.string ?? "", failed: $0["failed"]?.bool ?? false) }
                ?? .failure("The app was closed while this ran, so it may be done or not. Read the model before you change it.")
        }
    }
}

private extension ToolResult {
    var kept: JSONValue { ["text": .string(text), "failed": .bool(failed)] }
}

extension ProjectStore {
    /// The folder of a project's agents. No file of a model can be in it, because no name of one begins with a dot.
    static let agents = ".agents"
    private static let team = "\(agents)/team.json"

    /// Without the pictures, which are large. An agent that goes on after the app was closed is told where one was.
    /// When this throws, the store holds it and tries again.
    func save(_ record: TeamRecord, of id: UUID) throws {
        var record = record
        for index in record.members.indices {
            record.members[index].messages = record.members[index].messages.map(Self.kept)
            record.members[index].arrived = record.members[index].arrived.map(Self.kept)
            if let arrivals = record.members[index].arrivals {
                record.members[index].arrivals = .init(arrived: arrivals.arrived.map(Self.kept), carried: arrivals.carried.map(Self.kept))
            }
        }
        try keep(.agents(record), as: .agents(id))
    }

    func write(_ record: TeamRecord, of id: UUID) throws {
        let folder = folder(id), files = FileManager.default
        // The project may be deleted by now.
        guard files.fileExists(atPath: folder.path(percentEncoded: false)) else { return }
        try files.createDirectory(at: folder.appending(path: Self.agents), withIntermediateDirectories: true)
        let place = folder.appending(path: Self.team)
        func isThere(_ file: URL) -> Bool { files.fileExists(atPath: file.path(percentEncoded: false)) }
        if !mayWriteOver(isThere: isThere(place), isRead: !unread.contains(id)) {
            let free = (1...).lazy.map { folder.appending(path: "\(Self.agents)/unread-\($0).json") }.first { !isThere($0) }
            if let free { try files.moveItem(at: place, to: free) }
        }
        unread.remove(id)
        try JSONEncoder().encode(record).write(to: place, options: .atomic)
    }

    private static func kept(_ message: JSONValue) -> JSONValue { message.replacingPictures(with: "(A picture was here. It was not kept.)") }

    private static func kept(_ arrival: Incoming) -> Incoming { Incoming(kind: arrival.kind, blocks: arrival.blocks.map(kept)) }

    /// The agents as they were last saved, on the disk or not yet. Of a file that cannot be read whole at least the project
    /// memory comes, if that can be, and the file is kept.
    func team(of id: UUID) -> TeamRecord? {
        if let newest = unwrittenAgents(id) { return newest }
        let place = folder(id).appending(path: Self.team)
        guard FileManager.default.fileExists(atPath: place.path(percentEncoded: false)) else { return nil }
        do {
            return try JSONDecoder().decode(TeamRecord.self, from: Data(contentsOf: place))
        } catch {
            log.error("The agents could not be read: \(error, privacy: .public)")
            unread.insert(id)
            struct Memory: Decodable { var notes: [MemoryEntry]? }
            let memory = (try? Data(contentsOf: place)).flatMap { try? JSONDecoder().decode(Memory.self, from: $0) }
            return memory?.notes.map { TeamRecord(tree: treeInitial(), topology: AgentTopology.solo.rules, members: [], notes: $0) }
        }
    }
}
