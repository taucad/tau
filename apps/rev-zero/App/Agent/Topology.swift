import Foundation
import RevZeroCore

/// How the assistant shares out its work. Each is a value of the core's `Topology`, and all of them name the same roles.
nonisolated enum AgentTopology: String, CaseIterable, Codable, Identifiable, Sendable {
    /// The coordinator alone.
    case solo
    /// The coordinator leads, its workers do the work, and helpers find things out.
    case flat
    /// The coordinator leads threads that stay with the project and do the work. Both may send helpers to find things out.
    case threaded

    var id: String { rawValue }

    /// Who may start whom, with which permissions, and how much one request may use.
    var rules: Topology {
        switch self {
        case .solo: topologySolo()
        case .flat: topologyFlat()
        case .threaded: topologyThreaded()
        }
    }

    /// Whether the assistant leads others, and so leaves the change of the model to them.
    var isLed: Bool { roleLeads(topology: rules, role: AgentRole.coordinator.rawValue) }

    /// What Auto takes for a request of this size.
    init(for demand: Demand) { self = wantsTeam(demand: demand) ? .threaded : .solo }
}

/// What the person chose: one way to share out the work, or the app's pick for each request.
nonisolated enum TeamChoice: String, CaseIterable, Codable, Identifiable, Sendable {
    case auto, solo, flat, threaded

    var id: String { rawValue }

    /// `nil` when each request gets its own.
    var topology: AgentTopology? { AgentTopology(rawValue: rawValue) }

    var title: String {
        switch self {
        case .auto: "Auto"
        case .solo: "Solo"
        case .flat: "Workers"
        case .threaded: "Threads"
        }
    }

    var detail: String {
        switch self {
        case .auto: "Works alone, and leads threads when a design is big"
        case .solo: "One assistant does everything"
        case .flat: "The assistant leads. The sessions it starts do the work, several at a time"
        case .threaded: "The assistant leads. The work is done in threads, one for each big part, that you can open and reply to"
        }
    }

    /// Drawn for this app, in the asset catalog.
    var picture: String { "Team\(rawValue.capitalized)" }
}

/// The roles every topology names, by their place in it.
nonisolated enum AgentRole: UInt8, CaseIterable, Codable, Sendable {
    case coordinator, thread, worker, helper

    /// Projects from before had five. The third was a builder, and the last two, a reader and an inspector, are a helper.
    init(from decoder: any Decoder) throws {
        let place = try decoder.singleValueContainer().decode(UInt8.self)
        self = Self(rawValue: place) ?? .helper
    }

    /// Its name for the models and in the content pack.
    var name: String { "\(self)" }

    /// For the person, when the one that started it gave it no name.
    var title: String {
        switch self {
        case .coordinator: "Session"
        case .thread: "Thread"
        case .worker: "Building"
        case .helper: "Finding out"
        }
    }

    /// A conversation from before may still say one of the old names.
    init?(name: String) {
        switch name {
        case "builder": self = .worker
        case "reader", "inspector": self = .helper
        default:
            guard let role = Self.allCases.first(where: { $0.name == name }) else { return nil }
            self = role
        }
    }

    /// Those one of this role may start.
    func starts(in topology: Topology) -> [AgentRole] {
        let starts = topology.roles[Int(rawValue)].starts
        return Self.allCases.filter { starts & (1 << $0.rawValue) != 0 }
    }
}

extension AgentTool {
    /// The tool as the core knows it. The core decides who has it.
    nonisolated var kind: ToolKind {
        switch self {
        case .createProject: .createProject
        case .openProject: .openProject
        case .renameProject: .renameProject
        case .pinProject: .pinProject
        case .writeModel: .writeModel
        case .writeExactModel: .writeExactModel
        case .writeAssembly: .writeAssembly
        case .editModel: .editModel
        case .findPart: .findPart
        case .lookUpLibrary: .lookUpLibrary
        case .setParameters: .setParameters
        case .placeBeside: .placeBeside
        case .changeThing: .changeThing
        case .assignParts: .assignParts
        case .readModel: .readModel
        case .measureModel: .measureModel
        case .checkClaims: .checkClaims
        case .lookAtModel: .lookAtModel
        case .tryModel: .tryModel
        case .checkModel: .checkModel
        case .askModel: .askModel
        case .runChecks: .runChecks
        case .history: .history
        case .undo: .undo
        case .show: .show
        case .setAppearance: .setAppearance
        case .setChoices: .setChoices
        case .setInstructions: .setInstructions
        case .writeFeatures: .writeFeatures
        case .writeReport: .writeReport
        case .shareReport: .shareReport
        case .lookUpPart: .lookUpPart
        case .connectPins: .connectPins
        case .bench: .bench
        }
    }

    /// Whether it is of use only where there is a circuit.
    var isForCircuit: Bool { self == .connectPins || self == .bench }

    /// Those an agent of this role has. `sees` is whether its model takes pictures, and `others` whether somebody works on
    /// the project beside it. `tests` is whether the app has tests to run, and `circuit` whether a file of the project has a
    /// circuit in it: without one its tools cost nothing.
    static func offered(to role: AgentRole, in topology: Topology, sees: Bool = true, others: Bool = false, tests: Bool = false, circuit: Bool = false) -> [AgentTool] {
        allCases.filter { (tests || $0 != .runChecks) && (circuit || !$0.isForCircuit) && toolOffered(topology: topology, role: role.rawValue, sees: sees, others: others, tool: $0.kind) }
    }
}

/// What an agent can do with the others. Every answer comes from the core.
nonisolated enum TeamTool: String, CaseIterable, Sendable {
    case startAgent = "start_agent"
    case messageAgent = "message_agent"
    case listAgents = "list_agents"
    case readAgent = "read_agent"
    case wait
    case stopAgent = "stop_agent"
    case resolveThread = "resolve_thread"
    case renameAgent = "rename_agent"
    case chooseVariant = "choose_variant"
    case askPerson = "ask_person"
    case answerQuestion = "answer_question"
    case passQuestion = "pass_question"
    case writeMemory = "write_memory"
    case readMemory = "read_memory"
    case setTasks = "set_tasks"
    case switchModel = "switch_model"

    /// The tool a call means. Conversations from before the project's memory had its name still call it notes.
    init?(calledAs name: String) {
        switch name {
        case "write_note": self = .writeMemory
        case "read_notes": self = .readMemory
        default: self.init(rawValue: name)
        }
    }

    /// The tool as the core knows it. The core decides who has it.
    var kind: ToolKind {
        switch self {
        case .startAgent: .startAgent
        case .messageAgent: .messageAgent
        case .listAgents: .listAgents
        case .readAgent: .readAgent
        case .wait: .wait
        case .stopAgent: .stopAgent
        case .resolveThread: .resolveThread
        case .renameAgent: .renameAgent
        case .chooseVariant: .chooseVariant
        case .askPerson: .askPerson
        case .answerQuestion: .answerQuestion
        case .passQuestion: .passQuestion
        case .writeMemory: .writeMemory
        case .readMemory: .readMemory
        case .setTasks: .setTasks
        case .switchModel: .switchModel
        }
    }

    /// What it did, in the person's words. `nil` for what shows elsewhere: the tasks, a question, and the waiting. `other` is
    /// what the session is called that it is about. Every tool has its words here, or the app does not build.
    func words(for input: JSONValue?, as word: TeamWords, about other: String?, failed: Bool = false) -> String? {
        let name = other.map { "“\($0)”" } ?? "a \(word.one)"
        let title = input?["title"]?.string ?? ""
        return switch self {
        case .startAgent: failed ? "Could not start “\(title)”" : "Started “\(title)”"
        case .messageAgent: failed ? other == nil ? "A message did not arrive" : "A message to \(name) did not arrive" : "Wrote to \(name)"
        case .answerQuestion: failed ? "Could not answer \(name)" : "Answered \(name)"
        case .passQuestion where failed: "Could not pass on a question"
        case .passQuestion: input?["to"]?.number == nil ? "Left a question of \(name) to you" : "Passed on a question of \(name)"
        case .stopAgent: failed ? "Could not stop \(name)" : "Stopped \(name)"
        case .resolveThread: failed ? "Could not resolve \(name)" : "Resolved \(name)"
        case .renameAgent: failed ? "Could not rename \(name)" : "Renamed a \(word.one) to “\(title)”"
        case .chooseVariant: failed ? "Could not take the variant of \(name)" : "Took the variant of \(name)"
        case .switchModel where other == nil: failed ? "Could not change the project's model" : "Changed the project's model"
        case .switchModel: failed ? "Could not change the model of \(name)" : "Changed the model of \(name)"
        case .listAgents: "Looked through the \(word.many)"
        case .readAgent: failed ? "Could not read \(name)" : "Read \(name)"
        case .writeMemory where failed: "Could not save “\(title)” in the project memory"
        case .writeMemory: input?["text"]?.string?.isEmpty == false ? "Remembered “\(title)”" : "Took “\(title)” out of the project memory"
        case .readMemory: "Read the project memory"
        case .wait, .askPerson, .setTasks: nil
        }
    }

    /// What is one tap away from those words, always sentences.
    func detail(of input: JSONValue?) -> String? {
        let text: String? = switch self {
        case .messageAgent, .writeMemory: input?["text"]?.string
        case .answerQuestion: input?["answer"]?.string
        // The other session has it at its top.
        case .startAgent: nil
        case .listAgents, .readAgent, .wait, .stopAgent, .resolveThread, .renameAgent, .chooseVariant, .askPerson, .passQuestion, .readMemory, .setTasks, .switchModel: nil
        }
        return text?.isEmpty == false ? text : nil
    }

    /// `isMain` is whether it goes to the agent of the project's own conversation.
    private func summary(isMain: Bool) -> String {
        switch self {
        case .startAgent: "Give a task to a new agent. It works by itself, beside you, and reports back to you. Say everything it needs: it has not read this conversation. Use wait to rest until a report comes. For more work on something an agent already had, use message_agent instead. Give said and quote only for a model the person asked for by name. Without them the thread follows the project."
        case .messageAgent: "Write to an agent you started, to the one that started you, or to a thread beside you. One at work reads this with its next request. One that has finished or is resolved takes it up, and one you started reports back to you again. A thread beside you does not report back; ask it to write to you. You cannot write to a thread the person interrupted until they have written to it. Name a thread by its number when several share a title."
        case .listAgents: "See the agents you can write to: their numbers, titles, how far they are and what they said last. Your request already names the latest. Use this when they may have changed since."
        case .readAgent: "Read what was said in another agent's conversation, and its tasks. It does not disturb that agent."
        case .wait: "Rest until an agent you started reports. Returns at once if a report is already here."
        case .stopAgent: "Stop a worker or a helper you started, and everything it started. A thread cannot be stopped."
        case .resolveThread: "Resolve a thread you started when its work is no longer wanted, or when nothing is left to do in it. It ends work that still runs. It is refused while the person has not seen how its last turn ended, while a question waits in it, after they interrupted it, and while it works on something they wrote. When the person tells you to resolve it, give the number of their message in said and their words in quote. It counts only until they write in that thread again. When another thread goes on with the work, name it in replaced_by. It opens again when the person writes in it."
        case .renameAgent: "Give an agent you started another title, when its work is no longer what the title says."
        case .chooseVariant: "Take the variant of a thread you started into the model you work on. Look at the variants first, and measure them. When the person asked for variants to pick from, the choice is theirs: leave them open, say in a sentence each what sets them apart, and show them side by side. A variant you do not take stays open for the person."
        case .askPerson: "Ask one question and rest until the answer comes, which begins your next turn. Ask early, before you build on a guess, and only when the answer changes the result. What the model, the memory or the conversation shows, find out by yourself; what is easy to change later, decide by yourself and say so. The person sees your question on a card and may have read nothing else, so it has to make sense alone. When you can name the likely answers, give them as choices to tap; they can always write something else. Say what kind of question it is: a preference or a permission goes to the person, and a fact or an approach first to the agent that started you, if there is one. Never ask for passwords or other secrets."
        case .answerQuestion: "Answer the open question of another agent, which goes on with it at once. Only when you know it from the conversation, the model or the memory, not to be helpful with a guess. What is the person's to decide you can answer only with their own words, given as quote."
        case .passQuestion: "Give a question you were asked to somebody who knows the answer: another thread, the main conversation, which is 0, or the person."
        case .writeMemory: "Save something in the project memory, for every agent of this project, also later ones: a size that has to fit, a choice the person made, what was tried and did not work. An entry with the same title is replaced, and one without text is taken away. Every agent is told the titles of the newest, and older ones can still be read. Not for reports or for what the model shows by itself."
        case .readMemory: "Read the project memory: what the agents of this project have saved for each other."
        case .setTasks: "Keep the list of your tasks, which the person watches. Give the whole list each time: it replaces the one before. Call it in the same answer as your next other tool, so that it costs no time."
        case .switchModel where isMain: "Change the model when the person asks for it, and only then. Give the number of the message in which they ask, and quote it. It counts from the next request on and keeps the conversation and the tasks, so never start a new thread for it. If it is refused, do as the answer says. If you think another model would do better, tell the person why and let them decide. Never write a rule about models into the project's memory."
        case .switchModel: "Change your own model when the person asks for it here, and only then. Give the number of the message in which they ask, and quote it. It counts from your next request on. If you think another model would do better, tell the person why and let them decide."
        }
    }

    private func input(_ roles: [AgentRole], _ models: [ContentPack.Route], _ variants: Bool, isMain: Bool) -> JSONValue {
        func object(_ properties: JSONValue, _ required: JSONValue) -> JSONValue {
            ["type": "object", "properties": properties, "required": required, "additionalProperties": false]
        }
        let agent: JSONValue = ["type": "integer", "description": "The agent's number."]
        let (said, quote) = (Self.said(), Self.quote())
        let forward: JSONValue = ["type": "integer", "description": .string("Passes on the person's own newest messages here, word for word and with their pictures: 1 for the last one, at most \(passedOn(asked: .max)). The app copies them, and the person sees them there as theirs. Leave out when this is not about what they wrote.")]
        let title: JSONValue = ["type": "string", "description": "Two to four words for the work, in sentence case."]
        switch self {
        case .startAgent:
            var properties: [String: JSONValue] = [
                "role": ["type": "string", "enum": .array(roles.map { .string($0.name) })],
                "title": title,
                "forward": forward,
                "task": ["type": "string", "description": "All it needs to know beside a message you forward: what to do, which files or parts are its own, the sizes that have to fit, and what to report."],
                "effort": ["type": "string", "enum": .array(Effort.allCases.map { .string($0.rawValue) }), "description": "How hard it thinks: more for a part where shape or fit is hard to get right. Leave out for the project's usual. Beside threads, the others you start yourself always take the least."],
            ]
            if variants, roles.contains(.thread) {
                properties["own_variant"] = ["type": "boolean", "description": "Only for a thread. True to let it try its own version of the whole model, beside the one the person sees, which stays as it is until one is chosen. Only when the person asked for several versions, or said yes when you offered them with ask_person: then start a thread for each. Leave out when the threads each make a part of one model."]
            }
            if !models.isEmpty {
                let uses = models.map { "\($0.model) for \($0.suits) work" }.joined(separator: ", ")
                properties["model"] = [
                    "type": "string", "enum": .array(models.map { .string($0.model) }),
                    "description": .string("Which model it uses: \(uses). Leave out for the project's usual. It counts only while the person leaves the choice to the app, unless you give said and quote."),
                ]
                let when = "Only with model, when the person asked for that model by name for this work: "
                (properties["said"], properties["quote"]) = (Self.said(when), Self.quote(when))
            }
            return object(.object(properties), ["role", "title", "task"])
        case .messageAgent: 
            return object(["agent": agent, "text": ["type": "string", "description": "Your own words. Leave out when a message you forward says it all."], "forward": forward], ["agent"])
        case .listAgents:
            let states = standings().map { JSONValue.string($0.name) }
            return object(["state": ["type": "string", "enum": .array(states), "description": "Only those in this state. Leave out for all."]], [])
        case .readAgent:
            return object([
                "agent": agent,
                "last": ["type": "integer", "description": .string("How many of the newest messages, at most \(mostRead()). Leave out for \(usuallyRead()).")],
            ], ["agent"])
        case .renameAgent: return object(["agent": agent, "title": title], ["agent", "title"])
        case .wait: return object([:], [])
        case .stopAgent, .chooseVariant: return object(["agent": agent], ["agent"])
        case .resolveThread:
            let when = "Only when the person told you to resolve it, in a message newer than what they last wrote in that thread: "
            return object([
                "agent": ["type": "integer", "description": "The thread's number."],
                "replaced_by": ["type": "integer", "description": "The number of the open thread that goes on with its work, if there is one. The person is led there. Leave out when the work is done or no longer wanted."],
                "said": Self.said(when), "quote": Self.quote(when),
            ], ["agent"])
        case .switchModel:
            let model = "The model's name, such as Sonnet 5.6. “Auto” lets the app pick one for each request. "
            guard isMain else {
                return object(["model": ["type": "string", "description": .string(model)], "said": said, "quote": quote], ["model", "said", "quote"])
            }
            return object([
                "model": ["type": "string", "description": .string(model + "“none” takes a choice back: with for “all”, other models may be used again, and with for “new”, new ones start with yours.")],
                "agent": ["type": "integer", "description": "The number of one thread, when they ask for that one alone. An agent keeps the model it started with, so when they mean some that there are, call this for each. Leave out for this conversation."],
                "for": [
                    "type": "string", "enum": ["coordinator", "new", "all"],
                    "description": "Only without agent. all: they want this model alone in every thread from now on, such as “use only Sonnet”. new: what new threads or workers start with, and none that there is changes. coordinator: your own model here, which new ones start with too unless the person chose another for them. Leave out when they just name a model.",
                ],
                "said": said, "quote": quote,
            ], ["model", "said", "quote"])
        case .askPerson:
            let choice = object([
                "title": ["type": "string", "description": "The answer as the person would say it, in one to five words. It is sent to you when they tap it."],
                "detail": ["type": "string", "description": "What follows from it, good and bad, in one short sentence."],
                "advised": ["type": "boolean", "description": "True for the one you would take, if you have a reason. The detail says the reason."],
            ], ["title"])
            return object([
                "question": ["type": "string", "description": "One question in one sentence, in the person's words, that names the part it is about."],
                "why": ["type": "string", "description": "What the answer changes, in one short sentence. Leave out when the question or its choices say it."],
                "kind": [
                    "type": "string", "enum": .array(questionKinds().map { .string($0) }),
                    "description": "preference: what the person wants or likes. permission: something that costs, cannot be taken back or removes what they made. fact: a size or a fact that another agent may know. approach: how to do the work, where the result is the same for the person. When in doubt, preference.",
                ],
                "choices": ["type": "array", "items": choice, "description": "2 to 4 answers that differ. Leave out for an open question. Do not add one for something else."],
            ], ["question", "kind"])
        case .answerQuestion:
            return object([
                "agent": ["type": "integer", "description": "The number of the agent that asks."],
                "answer": ["type": "string", "description": "The answer, with what it stands on."],
                "quote": ["type": "string", "description": "The person's exact words to you that answer it. Needed when the question is theirs."],
            ], ["agent", "answer"])
        case .passQuestion:
            return object([
                "agent": ["type": "integer", "description": "The number of the agent that asks."],
                "to": ["type": "integer", "description": "The number of the one to give it to. Leave out for the person."],
            ], ["agent"])
        case .writeMemory:
            return object([
                "title": ["type": "string", "description": "What it is about, in a few words. Every agent sees the titles."],
                "text": ["type": "string", "description": "What to remember, short and complete, best under 600 characters. A longer one is saved as well. An empty text takes the entry away."],
                "keep": ["type": "boolean", "description": "True only for what the whole project goes by for good, such as a choice of the person's: every agent is always told of it. Leave out for everything else."],
            ], ["title", "text"])
        case .readMemory:
            return object(["title": ["type": "string", "description": "Read only what is about this: a title, or words of an entry. Leave out to read the memory from its newest entry back."]], [])
        case .setTasks:
            let task = object([
                "title": ["type": "string", "description": "What is done when it is done, in a few words, such as: Add hinges to the doors."],
                "state": ["type": "string", "enum": .array(SessionTask.State.allCases.map { .string($0.rawValue) })],
            ], ["title", "state"])
            return object(["tasks": ["type": "array", "items": task, "description": .string("Between 1 and \(SessionTask.limit), in order.")]], ["tasks"])
        }
    }

    /// The message in which the person asks for something, so that the app can look whether they did.
    static func said(_ when: String = "") -> JSONValue {
        ["type": "integer", "description": .string(when + "The number of the person's message in which they ask for this. It stands before their words, as in: (Message 12).")]
    }

    static func quote(_ when: String = "") -> JSONValue {
        ["type": "string", "description": .string(when + "Their words from that message that ask for it, letter for letter: at least three words, or the whole message when it is shorter. For a choice that they tapped after ask_person, the title of the choice.")]
    }

    /// Those an agent of this role has. `others` is whether the project has threads that one who starts nobody can write to.
    static func offered(to role: AgentRole, in topology: Topology, others: Bool = false) -> [TeamTool] {
        allCases.filter { toolOffered(topology: topology, role: role.rawValue, sees: true, others: others, tool: $0.kind) }
    }

    /// The same as they are sent, in the same words every time. `models` are those it may name for another.
    static func definitions(of role: AgentRole, in topology: Topology, others: Bool = false, variants: Bool = true, naming models: [ContentPack.Route] = []) -> [JSONValue] {
        let starts = role.starts(in: topology)
        return offered(to: role, in: topology, others: others).map { $0.definition(starts, models, variants: variants, isMain: role == .coordinator) }
    }

    static let memory = [writeMemory, readMemory]

    /// What the assistant is offered beside its own tools while the project has no sessions. The memory is kept with a project,
    /// so before there is one nothing can be asked to go into it.
    static func alone(hasProject: Bool) -> [JSONValue] { ([askPerson] + (hasProject ? memory : [])).map { $0.definition() } }

    /// As it is sent to a model.
    func definition(_ starts: [AgentRole] = [], _ models: [ContentPack.Route] = [], variants: Bool = true, isMain: Bool = true) -> JSONValue {
        let words = summary(isMain: isMain)
        let isWithout = self == .startAgent && starts.contains(.thread) && !variants
        return ["name": .string(rawValue), "description": .string(isWithout ? "\(words) \(variantsAreOff)" : words), "input_schema": input(starts, models, variants, isMain: isMain)]
    }
}

extension Denial {
    /// As the model that asked reads it.
    var words: String {
        switch self {
        case .notRunning: "Nothing is running now."
        case .notAllowed: "You cannot do that to that agent."
        case .notPermitted: "Your role does not allow that."
        case .tooManyAtOnce: "Too many agents are at work. Do it yourself if you can, or wait for one to report first."
        case .noRoom: "There is no room for another agent now."
        case .noSuchAgent: "No agent has that number."
        case .gone: "That agent has finished and is not at work."
        case .busy: "It, or an agent it started, is still working, or it waits for the person's answer."
        case .unread: "Something arrived that you have not read. Read it first."
        case .halted: "The person interrupted that work. What becomes of it is theirs to say. Nothing was changed."
        case .answering: "It has words it has not answered yet. Try again later."
        }
    }
}
