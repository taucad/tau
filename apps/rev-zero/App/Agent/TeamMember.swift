import Foundation
import Observation
import RevZeroCore

/// One agent as the app keeps it, beside the core's `Agent`, which knows only its number, its place and its state.
///
/// Like the assistant alone, it reads earlier turns as plain words and gets the model as it is now with each new turn. So
/// a thread that lives for weeks stays cheap, and nothing stale can be edited.
@Observable
final class TeamMember: Identifiable {
    /// A thread that is opened again gets a new one.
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
    @ObservationIgnored var arrived: [JSONValue] = []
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
    /// Why its model did not answer.
    @ObservationIgnored var failure: (any Error)?
    /// What the person gave the project, once it is read. It is sent before everything else and is not kept with the turn.
    @ObservationIgnored var added: [JSONValue]?

    init(id: UInt32, role: AgentRole, starter: UInt32, title: String, pick: ModelPick) {
        (self.id, self.role, self.starter, self.title, self.pick) = (id, role, starter, title, pick)
    }

    /// A turn begins, or its work is over: what was its last turn is words from now on.
    func forget() {
        (messages, answer, results, running) = ([], nil, [:], [:])
        (finding, plain, eased, said, asking, failure, added) = (nil, "", "", "", nil, nil, nil)
        (work, known, lastWords) = (TurnWork(base: 0, seen: [:], own: work.own), nil, LastWords())
        hasChangedBelow = false
    }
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
            messages: messages, arrived: arrived, calls: answer?.calls ?? [], results: results.mapValues(\.kept), aside: aside,
            request: request, changedAt: changedAt, seenAt: seenAt, log: log, tasks: tasks, former: former, asked: asked, halt: halt, view: view, variant: variant,
            recollection: recollection, known: known
        )
    }

    convenience init(_ record: TeamRecord.Member) {
        self.init(
            id: record.id, role: record.role, starter: record.starter, title: record.title,
            pick: ModelPick(model: record.model, effort: Effort(rawValue: record.effort) ?? .medium)
        )
        chat = record.chat
        messages = record.messages
        arrived = record.arrived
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
