import Foundation
import RevZeroCore

/// A project as the app lists it. `ProjectParts` says which file each part of it is saved in. The model's own text is in
/// files of its own.
nonisolated struct Project: Codable, Identifiable, Hashable, Sendable {
    var id: UUID
    var name: String
    var createdAt: Date
    var updatedAt: Date
    /// The file the model starts in, when it is not `main.scad`. An assembly starts in a `.usda` file.
    var entry: String?
    /// Values the person or the assistant set over the model's own, by parameter name.
    var overrides: [String: String] = [:]
    var chat: [ChatEntry] = []
    /// Kept at the top of the project list. Missing means no.
    var pinned: Bool?
    /// The account whose cloud has it. Nothing made under one account is sent to another.
    var cloudAccount: String?
    /// What it is called there. Missing means that the name comes from `id`.
    var cloudProject: String?
    /// Made in Tau, and opened here before Rev0 left those alone. It is kept, but neither shown nor sent. Missing means no.
    var isTaus: Bool?
    /// Set while the person has paused it. Nobody works here until they resume it.
    var pause: ProjectPause?
    /// What the person wants the assistant to keep in mind here.
    var instructions: String?
    /// What it gets with every request here.
    var context: [ContextItem]?
    /// How the assistant shares out its work here. Missing means as in the settings.
    var team: TeamChoice?
    /// Whether the assistant may make versions beside the model here. Missing means as in the settings.
    var variants: Bool?
    /// The model that answers here, or `ModelCatalog.auto`. Missing means as in the settings.
    var model: String?
    /// The number of the message or choice of the person's that `model` stands on. Missing means that nobody said.
    var modelSince: UInt64?
    /// “Use only this model”: it holds over what single threads chose before. Missing means no such limit.
    var onlyModel: String?
    /// The number that the limit stands on, also when that one lifted it.
    var onlySince: UInt64?
    /// How many messages and choices of the person's were counted here.
    var said: UInt64?
    /// Why the assistant's last answer here did not come, where it works alone.
    var failure: AnswerFailure?
    /// How hard it thinks here, or `ModelCatalog.usual`. Missing means as in the settings.
    var effort: String?
    /// What its models are designed for. Missing means as in the settings.
    var design: DesignGoal?
    /// How the person wants single parts made, by the names of the parts and in the core's words. Missing means as the model and
    /// the design say.
    var made: [String: String]?
    /// Where it came from on GitHub, and where its changes go.
    var source: GitHubSource?
    /// Whether its scene has more than its files say: something beside the model, or a place or finish of its own. Missing means no.
    var isMoreThanFiles: Bool?

    init(name: String, entry: String? = nil) {
        id = UUID()
        self.name = name
        self.entry = entry
        createdAt = .now
        updatedAt = .now
    }

    /// The values set over the model's own, as the engine takes them.
    var overrideList: [ParameterOverride] {
        overrides.sorted { $0.key < $1.key }.map { ParameterOverride(name: $0.key, literal: $0.value) }
    }

    var isPinned: Bool { pinned == true }
    var isPaused: Bool { pause != nil }

    static let defaultEntry = "main.scad"
    static let exactEntry = "main.ts"
    var start: String {
        get { entry ?? Self.defaultEntry }
        set { entry = newValue == Self.defaultEntry ? nil : newValue }
    }
    /// Whether the model is put together from other models.
    var isAssembly: Bool { modelKind(path: start) == .assembly }
    /// Whether the model is written as exact shapes, which a STEP file can hold.
    var isExact: Bool { modelKind(path: start) == .exact }
    /// The kernel of a model that is one file.
    var kernel: Kernel? { isExact ? .replicad : hasOutline ? .openscad : nil }
    /// Whether the model's text is in the language `modelOutline` reads.
    var hasOutline: Bool { modelKind(path: start) == .solids }
}

/// What a project was doing when the person paused it.
nonisolated struct ProjectPause: Codable, Hashable, Sendable {
    /// The request that goes on when they resume it, empty when the project's agents have it. Missing when nothing was under way.
    var request: String?
}

nonisolated struct ChatEntry: Codable, Identifiable, Hashable, Sendable {
    enum Role: String, Codable, Sendable { case person, assistant, problem }

    var id = UUID()
    var role: Role
    var text: String
    /// How many pictures went with it.
    var pictures: Int?
    /// Their names, to show them: see `ProjectStore.sentPicture(_:of:)`. Missing in what is older than this.
    var shown: [UUID]?
    /// Set when it was said to a model on this device, or by one. It is never sent to Tau.
    var staysHere: Bool?
    /// What wrote an answer: the id of a model, or one of the names below. Missing in what is older than this.
    var author: String?
    /// What was done before this was said.
    var work: WorkLog?
    /// The version of the scene that an answer was about, and for what the person said the one before anything was done
    /// about it. Missing in what is older than the scene.
    var version: String?
    /// The view of the scene that this was in.
    var view: String?
    /// Answers to a question that the person can tap.
    var choices: [Choice]?
    /// Set when this is a question to be answered, and what became of it.
    var question: Question?
    /// This stands for the question of a session. What became of it is kept there.
    var asks: QuestionLink?
    /// The question this answers with a tap. The card of the question shows it, so it is not shown a second time.
    var answers: UUID?
    /// Where the person wrote it, when an agent passed it on to this conversation.
    var forwarded: Forwarded?
    /// When it was said. Missing in what is older than this.
    var at: Date? = .now
    /// The number of what the person wrote or tapped, on one count for the whole project. Copies have none of their own.
    var number: UInt64?
    /// The title of the choice, when they tapped it. The rest of the words is then not theirs.
    var tapped: String?
    /// The person interrupted the work here, or it was cut off.
    var interrupted: Bool?
    /// This only says which model answers from here on.
    var modelLine: String?

    struct Choice: Codable, Hashable, Sendable {
        /// What is sent when it is tapped.
        var title: String
        /// What follows from it.
        var detail: String?
        /// The one the agent would take. It stands first.
        var isAdvised: Bool?
    }

    /// The app answered by itself, without the assistant.
    static let app = "app"
    /// Said aloud in a conversation. The app is not told which model speaks.
    static let voice = "voice"
}

nonisolated extension ChatEntry {
    /// The quiet line that says which model answers from here on. An older app shows it as a message of the app's.
    init(modelLine model: String) { self.init(role: .assistant, text: "Model: \(model)", author: Self.app, modelLine: model) }
}

nonisolated extension Project {
    /// What the core made of the choices here. Without a choice of its own it goes on following the settings.
    mutating func take(_ next: ProjectChoice, after before: ProjectChoice) {
        if (next.usual, next.usualSince) != (before.usual, before.usualSince) { (model, modelSince) = (next.usual.isEmpty ? ModelCatalog.auto : next.usual, next.usualSince) }
        (onlyModel, onlySince) = (next.only.isEmpty ? nil : next.only, next.onlySince == 0 ? nil : next.onlySince)
        said = next.said == 0 ? nil : next.said
    }

    /// Put the quiet line at the end of what was said. Of two without a word between them only the last counts.
    mutating func sayModel(_ model: String) { chat.sayModel(model) }
}

nonisolated extension [ChatEntry] {
    mutating func sayModel(_ model: String) {
        guard let last else { return }
        if last.modelLine != nil { self[count - 1] = ChatEntry(modelLine: model) } else { append(ChatEntry(modelLine: model)) }
    }
}
