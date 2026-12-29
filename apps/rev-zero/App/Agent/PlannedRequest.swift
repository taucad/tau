import Foundation
import RevZeroCore

/// How much of the open model the assistant reads: its text, the list it was made from, or its values alone.
nonisolated enum ModelDetail: String, Sendable { case source, features, values }

/// What a request to a model on the device is made of. Its window is small, so this is cut to fit.
struct DeviceAsk {
    var words: String
    var pictures: Int
    /// What the person gave the project, as blocks.
    var added: [JSONValue]
    /// Earlier requests and their answers, as messages.
    var earlier: [JSONValue]
    /// What this request has led to so far, as messages.
    var steps: [JSONValue]
}

extension AppModel {
    /// Ask a model on the device. It gets as much as fits, and less when it says that was still too much.
    func reply(
        to ask: DeviceAsk, from pick: ModelPick, _ pack: ContentPack, in session: AgentSession,
        onText: @escaping @MainActor @Sendable (String) -> Void
    ) async throws -> Reply {
        guard let profile = pack.profile(for: pick.model) else { throw DeviceModelError.cannotAnswer("Rev0 does not offer this model now.") }
        let provider = providers.provider(for: pick.model)
        let request = PlannedRequest(ask, for: pick.model, profile, pack, of: session.document, in: self)
        var cut = await request.plan(for: provider.capacity(of: pick.model))
        // Each level is shorter than the one before; that this ends is proved.
        while cut != .tooLong {
            do {
                let origin = RequestOrigin(project: session.document?.id, kernel: kernelLabel(in: session))
                return try await provider.reply(to: request.body(cut), for: origin, onText: onText)
            } catch DeviceModelError.tooLong {
                cut = contextShorter(cut: cut)
            }
        }
        throw DeviceModelError.tooLong("That is too much for \(models.name(of: pick.model)) to read at once. Ask for less, shorten your instructions, or pick one of Tau's models.")
    }

    /// The project that is worked on, in as few words as a small model needs.
    fileprivate func screen(_ detail: ModelDetail, of document: ModelDocument?) -> String {
        var lines: [String] = []
        if let document {
            lines.append("The project “\(document.project.name)” is open.")
            lines.append(document.summary(detail))
            if let title = document.selectedTitle { lines.append("They have selected the part “\(title)”. “This” or “it” most likely means it.") }
        } else {
            lines.append("No project is open. A new model starts a new project.")
        }
        return "<screen>\n\(lines.joined(separator: "\n"))\n</screen>"
    }
}

/// The parts of one request, and the body made of those that fit.
struct PlannedRequest {
    private var model: String
    private var limit: Int
    private var temperature: Double
    private var showsSchema: Bool
    private var system: [JSONValue]
    private var tools: [JSONValue]
    private var words, added: String
    private var whole, values: String
    private var earlier, steps: [JSONValue]

    init(_ ask: DeviceAsk, for model: String, _ profile: ContentPack.Profile, _ pack: ContentPack, of document: ModelDocument?, in app: AppModel) {
        self.model = model
        limit = profile.reply ?? pack.maximumTokens
        temperature = profile.temperature ?? 0
        showsSchema = profile.schemaInPrompt ?? false
        let instructions = profile.instructions ?? pack.instructions
        let own = [app.standingInstructions(in: document)].filter { !$0.isEmpty }
        system = [["type": "text", "text": .string((instructions + own).joined(separator: "\n\n"))]]
            + (profile.examples ?? []).map { ["type": "example", "ask": .string($0.ask), "step": .string($0.step)] }
        tools = AgentTool.definitions(for: profile, document: document)
        words = ask.words + (ask.pictures > 0 ? "\n(They added pictures here: \(ask.pictures). You cannot see them.)" : "")
        added = ask.added.map { $0["text"]?.string ?? "(You cannot see it.)" }.joined(separator: "\n")
        whole = app.screen(profile.screen.flatMap(ModelDetail.init(rawValue:)) ?? .source, of: document)
        values = app.screen(.values, of: document)
        earlier = profile.history == false ? [] : ask.earlier
        // The newest step and what came of it. The screen shows what the ones before did.
        steps = profile.keeps == "step" ? ask.steps.suffix(2) : ask.steps
    }

    func plan(for capacity: Capacity) async -> Cut {
        guard let window = capacity.window else { return .whole }
        func count(_ texts: [String]) async -> UInt32 {
            // Beside its text, each turn has marks around it.
            var sum = 0
            for text in texts where !text.isEmpty { sum += await capacity.count(text) + 12 }
            return UInt32(clamping: sum)
        }
        let request = DeviceRequest(body(.whole))
        let need = ContextNeed(
            fixed: await count([request.instructions] + request.examples.map(\.text) + (showsSchema ? [request.schema] : [])),
            request: await count([words]), last: await count(steps.map { DeviceRequest.turn($0).text }),
            history: await count([added] + earlier.map { DeviceRequest.turn($0).text }), screen: await count([whole]), values: await count([values]),
            reply: UInt32(clamping: limit)
        )
        return contextPlan(window: UInt32(clamping: window), need: need)
    }

    func body(_ cut: Cut) -> JSONValue {
        let text = [cut == .whole ? added : "", cut == .valuesOnly ? values : whole, words].filter { !$0.isEmpty }.joined(separator: "\n\n")
        let request: JSONValue = ["role": "user", "content": [["type": "text", "text": .string(text)]]]
        return [
            "model": .string(model),
            "max_tokens": .number(Double(limit)),
            "temperature": .number(temperature),
            "schema_in_prompt": .bool(showsSchema),
            "system": .array(system),
            "tools": .array(tools),
            "messages": .array((cut == .whole ? earlier : []) + [request] + steps),
        ]
    }
}

// MARK: - A model from a list

extension AppModel {
    /// Make the model from a list of features, in a new project when none is open.
    func writeFeatures(_ input: JSONValue, work: inout TurnWork, in session: AgentSession) async -> ToolResult {
        let model: FeatureModel
        do {
            model = try featuresToOpenscad(json: input.text)
        } catch FeatureError.Problems(let problems) {
            return .failure("Nothing was changed. Correct this and send the whole list again:\n" + problems.joined(separator: "\n"))
        } catch {
            return .failure(message(for: error))
        }
        if session.document == nil {
            let name = input["name"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            do { try await create(named: name.isEmpty ? "Untitled" : name, in: session) } catch { return .failure(message(for: error)) }
            work.saw(session.document)
        }
        guard let document = session.document else { return .failure("The project did not open.") }
        guard document.isEmpty || document.project.hasOutline else {
            return .failure("This project is not made of solids and cuts, so write_features cannot remake it.")
        }
        await document.caughtUp()
        guard !work.isStopped else { return .failure(AgentTool.stopped) }
        guard editIsCurrent(base: work.base, current: document.revision) else {
            var result = await report(on: document, work: &work, withSource: true)
            result.text = "Not applied: the person changed the model while you were working. This is the model now.\n" + result.text
            result.failed = true
            return result
        }
        let (before, shown, revision) = (document.scene?.build.instances, document.version, document.revision)
        let next = document.replaced(by: model.source, startingIn: Project.defaultEntry)
        let answer = document.write(next.files, start: next.start, by: work.author)
        work.wrote(document, after: revision)
        let (expectedAt, landed) = (document.revision, await answer?.value)
        if answer != nil, let refusal = landed.refusal { return .failure(refusal) }
        work.landed(landed, on: shown, of: document)
        work.expectation = Expectation(size: input["size"]?.array?.compactMap(\.number) ?? [], bodies: model.bodies)
        work.expectedAt = expectedAt
        work.look = ""
        var result = await report(on: document, work: &work, withSource: false)
        if !result.failed, before == document.scene?.build.instances { result.text += "\nNothing visible changed." }
        return result
    }
}
