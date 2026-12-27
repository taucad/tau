import Foundation
import Observation
import RevZeroCore

/// One request at a time, from what the person said to a finished change.
///
/// Earlier turns are replayed as plain words and the model's current text is sent fresh with each request.
/// Nothing stale can be edited, and a long conversation stays cheap.
@Observable
final class AgentSession {
    private(set) var isWorking = false
    /// When the request under way began.
    private(set) var began: Date?
    /// What it is doing, in a few words. Screens show it through `activity`.
    private(set) var progress = "" {
        didSet { if progress != oldValue { away.say(progress) } }
    }
    /// The reply as it arrives, and the last one until it is dismissed.
    private(set) var reply = ""
    private(set) var problem: String?
    /// True when `problem` is that nobody is signed in.
    private(set) var needsSignIn = false
    /// True when `problem` is that the account has too little credit.
    private(set) var needsCredit = false
    /// True when `problem` is the question whether requests may go to an outside AI.
    private(set) var needsPermission = false
    /// The companies that question names.
    private(set) var recipients: [String] = []
    /// True when `problem` is that the request ended while the person was in another app.
    private(set) var canGoOn = false
    /// How the device would make what this request asks for. `either` when it is no new model, or is not clear.
    private(set) var making = Making.either

    /// Another model to offer, when the one the person chose did not answer.
    private(set) var alternative: String?
    /// A model on this device to offer for one request, when Tau could not answer it. It never takes over by itself.
    private(set) var standIn: String?

    private struct Request {
        var words: String
        var pictures: [Attachment]
        /// Whether the conversation has it already.
        var isSaid = false
        /// Whether the person wants the assistant for it, and not a quick change.
        var isForAssistant = false
        /// The model on this device the person wants for this request alone.
        var standIn: String?
        /// Whether some of it may be done already.
        var isResumed = false
    }

    /// Values changed on the device, without the assistant.
    private struct Quick {
        var project: UUID
        /// The change itself. Anything done to the model after it has a later one.
        var revision: UInt64
        var values: [Adjustment]
        var request: Request
    }
    private var quick: Quick?

    /// Whether the last request was answered by a quick change that is still the newest one.
    var canTakeBack: Bool {
        guard let quick, let document = app.document, document.id == quick.project else { return false }
        return editIsCurrent(base: quick.revision, current: document.revision)
    }

    /// A command done or a question answered on the device, without the assistant.
    private struct Obeyed {
        var request: Request
        /// The change it took back or made again, to be reversed when the words were read wrongly.
        var step: (command: Command, project: UUID, revision: UInt64)?
    }
    private var obeyed: Obeyed?

    /// An example that already is what was asked for, and the request it was found for.
    private var offer: (example: Example, request: UInt64)?
    /// Counts the requests.
    private var count: UInt64 = 0

    /// The example to show beside the work, while the work goes on.
    var example: Example? {
        offer.flatMap { offerStands(offeredFor: $0.request, current: count, isWorking: isWorking) ? $0.example : nil }
    }

    /// Whether the assistant can still have the last request, which the app answered by itself.
    var canAskInstead: Bool { canTakeBack || obeyed != nil }

    /// What a request may wait for the readings on the device, all together. After that the assistant gets it.
    private static let patience = Duration.milliseconds(1_500)

    /// Whether the model has answered anything to this request. From then on another one cannot take over unseen.
    @ObservationIgnored private var hasAnswer = false
    /// Whether the system ended the request while the app was away.
    @ObservationIgnored private var wasCutShort = false
    @ObservationIgnored let away = AwayWork()
    /// What to ask again with `alternative` or `standIn`, after it was cut short, or once there is credit or permission.
    @ObservationIgnored private var unanswered: Request?
    @ObservationIgnored private var task: Task<Void, Never>?
    /// Words that arrived and are not on the screen yet.
    @ObservationIgnored private var arrived: [Character] = []
    @ObservationIgnored private var writing: Task<Void, Never>?
    @ObservationIgnored unowned let app: AppModel

    init(app: AppModel) { self.app = app }

    func send(_ words: String, pictures: [Attachment] = []) {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty || !pictures.isEmpty else { return }
        start(Request(words: words.isEmpty ? "Use this picture." : words, pictures: pictures))
    }

    /// Ask again with the model that was offered. It takes the place of the person's choice, if they made one.
    func retry() {
        guard let alternative, let unanswered, !isWorking else { return }
        // Auto passes over the model that failed by itself.
        if app.models.choice(app.content.pack) != nil { app.models.choose(alternative) }
        start(unanswered)
    }

    /// Ask again on this device, this once. Auto stays chosen.
    func askHere() {
        guard let standIn, var request = unanswered, !isWorking else { return }
        request.standIn = standIn
        if request.isSaid { app.document?.keepRequestHere() }
        start(request)
    }

    /// Take the quick change back.
    func takeBack() {
        guard canTakeBack, !isWorking else { return }
        app.document?.undo()
        quick = nil
        dismiss()
    }

    /// It was read wrongly: take it back, and let the assistant have the same words.
    func askInstead() {
        guard canAskInstead, !isWorking, var request = obeyed?.request ?? quick?.request else { return }
        if let step = obeyed?.step, let document = app.document, document.id == step.project,
           editIsCurrent(base: step.revision, current: document.revision) {
            step.command == .undo ? document.redo() : document.undo()
        }
        if obeyed == nil { takeBack() }
        dismiss()
        (request.isSaid, request.isForAssistant) = (true, true)
        start(request)
    }

    /// Change the values a request asks for, when it asks for nothing else. Returns whether it is dealt with.
    private func change(_ request: Request, within patience: Duration) async -> Bool {
        let last = canTakeBack ? quick?.values ?? [] : []
        quick = nil
        guard !request.isForAssistant, request.pictures.isEmpty, let document = app.document, !document.isEmpty else { return false }
        let base = document.revision
        let values = await QuickChange.reading(of: request.words, in: document, last: last, within: patience)
        // Stopped, or the project was closed: there is nothing left to answer.
        guard !Task.isCancelled, app.document === document else { return true }
        var step = quickStep(phase: .reading, event: .read(understood: values != nil, base: base, current: document.revision))
        guard step.effect == .change, let values else { return false }
        progress = "Adjusting sizes"
        _ = document.set(Dictionary(values.map { ($0.parameter, $0.literal) }) { first, _ in first })
        step = quickStep(phase: step.next, event: .changed(revision: document.revision))
        let revision = document.revision
        await document.settled()
        guard app.document === document else { return true }
        step = quickStep(phase: step.next, event: .built(succeeded: document.failure == nil, current: document.revision))
        switch step.effect {
        case .answer:
            quick = Quick(project: document.id, revision: revision, values: values, request: request)
            reply = values.sentence
            return true
        case .takeBackAndHand:
            document.undo()
            return Task.isCancelled
        default: return Task.isCancelled
        }
    }

    /// Do what a request commands, or answer it from the model. Returns whether it is dealt with.
    private func obey(_ request: Request, within patience: Duration) async -> Bool {
        guard !request.isForAssistant, request.pictures.isEmpty else { return false }
        let document = app.document
        let base = document?.revision ?? 0
        let command = await QuickCommand.reading(of: request.words, in: app, within: patience)
        guard !Task.isCancelled, app.document === document else { return true }
        // Something else was changed meanwhile, and “undo” would take that back.
        guard let command, editIsCurrent(base: base, current: document?.revision ?? 0) else { return false }
        guard let said = await app.obey(command) else { return Task.isCancelled }
        reply = said
        obeyed = Obeyed(request: request)
        if let document, changesModel(command: command.command) {
            obeyed?.step = (command.command, document.id, document.revision)
        }
        return true
    }

    /// Look for an example beside the assistant's work, which does not wait for it.
    private func findExample(for words: String) {
        let request = count
        Task {
            guard let example = await ExampleOffer.example(for: words, measurements: app.measurements) else { return }
            if offerStands(offeredFor: request, current: count, isWorking: isWorking) { offer = (example, request) }
        }
    }

    /// Open a copy of the example that was offered, in place of the assistant's work.
    func openExample() {
        guard let example else { return }
        offer = nil
        Task { do { try await app.open(example) } catch { app.problem = message(for: error) } }
    }

    /// Nothing has gone out yet. What was asked goes now; a conversation is started by its own button.
    func allow() {
        guard needsPermission, !isWorking else { return }
        app.models.allowed.formUnion(recipients)
        if let unanswered { start(unanswered) } else { dismiss() }
    }

    /// The question names every company that a request can go to now, so that a yes is asked for once.
    private func ask(for company: String) {
        let voice = app.conversation.isAvailable ? [Sending.voiceRecipient] : []
        recipients = Set(app.models.recipients + voice + [company]).sorted()
        needsPermission = true
    }

    /// Before a spoken conversation, which has no request to wait with.
    func askPermission(for company: String) {
        guard !isWorking else { return }
        dismiss()
        problem = PermissionError.question
        ask(for: company)
    }

    /// Ask again after credit was added. It costs some, so only the person's tap does this.
    func askAgain() {
        guard needsCredit, let unanswered, !isWorking else { return }
        start(unanswered)
    }

    /// Go on with a request that ended while the person was away.
    func goOn() {
        guard canGoOn, var request = unanswered, !isWorking else { return }
        // Not a quick change: that could be made twice.
        (request.isForAssistant, request.isResumed) = (true, true)
        start(request)
    }

    private func start(_ request: Request) {
        guard !isWorking else { return }
        // Before anything else reads it, on the device or outside.
        if let refusal = Refusals.reason(for: request.words) {
            dismiss()
            problem = refusal.plain
            return
        }
        isWorking = true
        began = .now
        needsSignIn = false
        needsCredit = false
        needsPermission = false
        canGoOn = false
        wasCutShort = false
        alternative = nil
        standIn = nil
        unanswered = nil
        progress = "Thinking"
        clearReply()
        problem = nil
        hasAnswer = false
        obeyed = nil
        offer = nil
        count += 1
        let staysHere = request.standIn != nil || app.models.isPrivate(app.content.pack) ? true : nil
        let entry = ChatEntry(role: .person, text: request.words, pictures: request.pictures.isEmpty ? nil : request.pictures.count, staysHere: staysHere)
        task = Task {
            let place = app.document?.id
            let isNew = app.document?.isEmpty ?? true
            // A request made on the project list belongs to the project it ends up in.
            if place != nil, !request.isSaid { app.document?.say(entry) }
            let end = ContinuousClock.now + Self.patience
            var isDone = await change(request, within: Self.patience)
            if !isDone { isDone = await obey(request, within: end - .now) }
            progress = isDone ? "" : "Thinking"
            let pack = app.content.pack
            // Beside the choice of a model, so that the two wait once. A picture has to be understood, which the words
            // do not show.
            let kernel = !isDone && request.pictures.isEmpty && app.awaitsKernel ? Task { await KernelChoice.making(of: request.words, measurements: app.measurements) } : nil
            let isAuto = app.models.choice(pack) == nil && request.standIn == nil
            let demand = isAuto && !isDone ? await Router.demand(of: request.words, pictures: request.pictures.count, in: app.document, measurements: app.measurements) : .standard
            var pick = request.standIn.map { ModelPick(model: $0, effort: app.models.effort(in: pack, for: $0)) } ?? app.models.pick(for: demand, pack)
            making = await kernel?.value ?? .either
            // After what the assistant waits for, so that this does not hold it up.
            if !isDone, isNew, !request.isForAssistant, request.pictures.isEmpty { findExample(for: request.words) }
            do {
                if !isDone, app.models.destination(of: pick, pack) == .nowhere {
                    let trouble = app.models.trouble(with: pick.model, pack) ?? "\(app.models.name(of: pick.model)) cannot answer now."
                    throw DeviceModelError.cannotAnswer("\(trouble) Pick another model to go on.")
                }
                while !isDone {
                    do {
                        try await turn(request, with: pick)
                        break
                    } catch let error where isAuto && !hasAnswer && Self.isFailure(of: error) {
                        // Nothing was said or changed yet, so the next model can take over. A model that failed is not
                        // picked again, so this ends.
                        let failed = pick.model
                        app.models.rest(failed)
                        pick = app.models.pick(for: demand, pack)
                        if pick.model == failed { throw error }
                    }
                }
            } catch let error where wasCutShort || error is AwayError {
                problem = message(for: AwayError.stopped)
                canGoOn = true
            } catch is CancellationError {
            } catch let error as URLError where error.code == .cancelled {
            } catch {
                problem = message(for: error)
                if case AccountError.signedOut = error { needsSignIn = true }
                if case PermissionError.missing(let company) = error { ask(for: company) }
                if case GatewayError.status(402, _) = error {
                    needsCredit = true
                    app.credit.forgetAdded()
                }
                if Self.isFailure(of: error) {
                    problem = "\(app.models.name(of: pick.model)) did not answer. \(message(for: error))"
                    app.models.rest(pick.model)
                    let other = app.models.substitute(for: demand, pack).model
                    if other != pick.model { alternative = other }
                }
                // Pictures would be lost on a model here, because none of them sees any.
                if isAuto, !hasAnswer, request.pictures.isEmpty, Self.isOutOfReach(error) { standIn = app.models.standIn(pack) }
            }
            // The conversation keeps all of it, also after a stop.
            finishWriting()
            if place == nil, !request.isSaid { app.document?.say(entry) }
            if alternative != nil || standIn != nil || needsCredit || needsPermission || canGoOn {
                unanswered = request
                unanswered?.isSaid = request.isSaid || app.document != nil
            }
            if !reply.isEmpty { app.document?.say(ChatEntry(role: .assistant, text: reply, staysHere: staysHere, author: isDone ? ChatEntry.app : pick.model)) }
            // A question is no part of what was said.
            if let problem, !needsPermission { app.document?.say(ChatEntry(role: .problem, text: problem)) }
            // The app may be suspended as soon as the system hears that this is over.
            if away.isAway { await app.document?.saveNow() }
            away.end(succeeded: problem == nil && !Task.isCancelled)
            isWorking = false
            progress = ""
        }
    }

    func stop() { task?.cancel() }

    /// Stop and say goodbye to the open project, before another takes its place. What was said stays in its conversation.
    func leave() async {
        if isWorking {
            task?.cancel()
            await task?.value
        }
        dismiss()
    }

    /// Returns when nothing is being worked on.
    func finished() async { await task?.value }

    /// Whether the model or the way to it failed, so that another one may do better.
    private static func isFailure(of error: any Error) -> Bool {
        guard case GatewayError.status(let code, _) = error else { return false }
        return code == 404 || code == 429 || code >= 500
    }

    /// Whether Tau could not answer at all: offline, signed out, without credit or permission, or down.
    private static func isOutOfReach(_ error: any Error) -> Bool {
        if case GatewayError.status(402, _) = error { return true }
        return error is URLError || error is AccountError || error is PermissionError || isFailure(of: error)
    }

    // MARK: - Writing the reply

    /// The network brings words in lumps. They go on the screen at an even pace, faster while more of them wait, so the
    /// reply is never far behind and never jumps.
    private func write(_ words: String) {
        arrived += words
        if progress == "Thinking" { progress = "Writing" }
        guard writing == nil else { return }
        writing = Task { [weak self] in
            while !Task.isCancelled, self?.writeNext() == true { try? await Task.sleep(for: .milliseconds(16)) }
        }
    }

    /// Returns false when there is nothing left to write.
    private func writeNext() -> Bool {
        let count = min(arrived.count, max(2, arrived.count / 8))
        guard count > 0 else {
            writing = nil
            return false
        }
        reply += String(arrived.prefix(count))
        arrived.removeFirst(count)
        return true
    }

    private func finishWriting() {
        writing?.cancel()
        writing = nil
        guard !arrived.isEmpty else { return }
        reply += String(arrived)
        arrived = []
    }

    private func clearReply() {
        writing?.cancel()
        writing = nil
        arrived = []
        reply = ""
    }

    func dismiss() {
        clearReply()
        problem = nil
        needsSignIn = false
        needsCredit = false
        needsPermission = false
        canGoOn = false
        alternative = nil
        standIn = nil
        unanswered = nil
        obeyed = nil
    }

    private func turn(_ request: Request, with pick: ModelPick) async throws {
        let pack = app.content.pack
        var messages = history(toTau: !ModelCatalog.isOnDevice(pick.model))
        let earlier = messages.count
        let resumed = request.isResumed ? "\n\n(You were stopped while you worked on this, so some of it may be done. Look at the model before you change it.)" : ""
        let words: JSONValue = ["type": "text", "text": .string(app.screenDescription(for: pick) + "\n\n" + request.words + resumed)]
        messages.append(["role": "user", "content": .array([words] + request.pictures.map(\.block))])
        let isBrief = ModelCatalog.isOnDevice(pick.model) && pack.profile(for: pick.model)?.pictures == false
        var work = TurnWork(base: app.document?.revision ?? 0, isBrief: isBrief)
        var state = turnInitial()
        var check = ModelCheck.sound
        var added = await context(of: app.document?.project)

        while true {
            // The request may have opened another project, which brings its own.
            if app.document?.id != added.project { added = await context(of: app.document?.project) }
            let answer = try await askThrough(pack, pick, messages, request, after: earlier, with: added.blocks)
            hasAnswer = true
            app.models.answered(pick.model)
            try Task.checkCancellation()
            if answer.stopReason == "max_tokens" { throw GatewayError.stream("That was too much for one go. Ask for a smaller step.") }
            if answer.stopReason == "refusal" { throw GatewayError.stream("The assistant declined this request.") }
            var step = turnStep(state: state, wantsTools: answer.stopReason == "tool_use", stopped: Task.isCancelled)
            if step.decision == .check {
                progress = "Checking the model"
                check = await app.check(&work)
                step = turnChecked(state: step.next, verdict: check.verdict, stopped: Task.isCancelled)
            }
            state = step.next
            switch step.decision {
            // `check` cannot follow a check; that is proved.
            case .finish, .check:
                // The last words come at the same pace.
                await writing?.value
                return
            case .finishFlawed:
                problem = "One thing is still not right. \(check.plain)"
                return
            case .repair:
                // The provider refuses an empty message.
                messages.append(["role": "assistant", "content": .array(answer.content.isEmpty ? [["type": "text", "text": "Done."]] : answer.content)])
                messages.append(check.message)
                progress = "Correcting the model"
                continue
            case .stopped: throw CancellationError()
            case .giveUp: throw GatewayError.stream("The assistant could not get this right. Try describing it another way.")
            case .runTools: break
            }
            messages.append(["role": "assistant", "content": .array(answer.content)])
            var results: [JSONValue] = []
            for call in answer.calls {
                try Task.checkCancellation()
                progress = AgentTool(rawValue: call.name)?.progress ?? "Working"
                let before = app.document.map { ($0.id, $0.revision) }
                let result = await app.run(call, work: &work)
                let changed = app.document.map { $0.id == before?.0 && $0.revision != before?.1 } ?? false
                state = turnToolResult(state: state, failed: result.failed, changed: changed)
                results.append(result.message(for: call))
            }
            messages.append(["role": "user", "content": .array(results)])
            progress = "Thinking"
        }
    }

    /// Ask, and ask again when the connection broke only because the app was away.
    private func askThrough(
        _ pack: ContentPack, _ pick: ModelPick, _ messages: [JSONValue], _ request: Request, after earlier: Int, with added: [JSONValue]
    ) async throws -> Reply {
        var pickUps: UInt32 = 0
        while true {
            // A model on this device needs the graphics processor, which an app in the background may not use.
            if !ModelCatalog.isOnDevice(pick.model) { away.begin { [weak self] in await self?.cutShort() } }
            let (wasAway, departures) = (away.isAway, away.departures)
            do {
                return try await ask(pack, pick, messages, request, after: earlier, with: added)
            } catch let error where Self.isBrokenLine(error) {
                switch lineBroke(left: wasAway || away.departures != departures, isAway: away.isAway, pickUps: pickUps) {
                case .tell: throw error
                case .offer: throw AwayError.stopped
                case .wait:
                    away.end(succeeded: false)
                    try await away.untilBack()
                case .askAgain: break
                }
                try Task.checkCancellation()
                pickUps += 1
                progress = "Going on"
            }
        }
    }

    /// The system ended the time in the background, or the person did on the Lock Screen.
    private func cutShort() async {
        guard isWorking else { return }
        wasCutShort = true
        task?.cancel()
        // The app is suspended right after this, perhaps before the request has come to its end.
        await app.document?.saveNow()
    }

    /// Whether the connection ended before the reply did.
    private static func isBrokenLine(_ error: any Error) -> Bool {
        switch error {
        case let error as URLError: error.code != .cancelled
        case GatewayError.unfinished, AccountError.unreachable: true
        default: false
        }
    }

    /// `messages` has `request` after the `earlier` ones. `added` is what the person gave the project.
    private func ask(
        _ pack: ContentPack, _ pick: ModelPick, _ messages: [JSONValue], _ request: Request, after earlier: Int, with added: [JSONValue]
    ) async throws -> Reply {
        #if DEBUG
        if ["talk-working", "offer", "working", "working-conversation", "working-list"].contains(Demo.view) { try await Task.sleep(for: .seconds(60)) }
        try Demo.breakLine(of: away)
        if let scripted = Demo.nextReply(to: messages) {
            reply = scripted.text
            return scripted
        }
        if Demo.view == "no-credit" { throw GatewayError.status(402, nil) }
        #endif
        // Only the newest reply is shown; what came before a tool call was a step, not the answer.
        clearReply()
        if ModelCatalog.isOnDevice(pick.model) {
            let ask = DeviceAsk(
                words: request.words, pictures: request.pictures.count, added: added,
                earlier: Array(messages.prefix(earlier)), steps: Array(messages.dropFirst(earlier + 1))
            )
            return try await app.reply(to: ask, from: pick, pack) { [weak self] text in self?.write(text) }
        }
        // Every request that leaves the device passes here, so none goes out unasked.
        guard let company = app.models.recipient(of: pick.model) else { throw PermissionError.unnamed }
        guard app.models.allowed.contains(company) else { throw PermissionError.missing(company) }
        let canSee = app.models.canSee(pick.model)
        let sent = Self.with(added, messages)
        let body: JSONValue = [
            "model": .string(pick.model),
            "max_tokens": .number(Double(pack.maximumTokens)),
            "stream": true,
            "thinking": ["type": "adaptive", "display": "omitted"],
            "output_config": ["effort": .string(pick.effort.rawValue)],
            "system": .array(system(pack)),
            "tools": canSee ? AgentTool.definitions : AgentTool.definitionsWithoutPictures,
            "messages": .array(Self.marked(canSee ? sent : sent.map(\.withoutPictures))),
        ]
        let origin = RequestOrigin(project: app.document?.id, kernel: app.kernelLabel)
        return try await app.providers.provider(for: pick.model).reply(to: body, for: origin) { [weak self] text in self?.write(text) }
    }

    /// What the person added to a project, as it is sent.
    private func context(of project: Project?) async -> (project: UUID?, blocks: [JSONValue]) {
        guard let project, project.context != nil else { return (project?.id, []) }
        return (project.id, await app.store.blocks(of: project))
    }

    /// It comes before everything that was said, so the provider keeps it from one request to the next.
    private static func with(_ context: [JSONValue], _ messages: [JSONValue]) -> [JSONValue] {
        guard !context.isEmpty, case .object(var first) = messages.first, case .array(let said) = first["content"],
              case .object(var end) = context.last
        else { return messages }
        end["cache_control"] = ["type": "ephemeral"]
        first["content"] = .array(Array(context.dropLast()) + [.object(end)] + said)
        return [.object(first)] + messages.dropFirst()
    }

    /// The person's own instructions come last, so that a change to them leaves the rest in the provider's cache.
    private func system(_ pack: ContentPack) -> [JSONValue] {
        var blocks = instructions(pack)
        let own = app.standingInstructions
        if !own.isEmpty { blocks.append(["type": "text", "text": .string(own)]) }
        return blocks
    }

    /// First what every request has, in the same words every time, so the provider's prompt cache holds. Then what only
    /// one kernel needs, without the kernel that was decided against.
    ///
    /// The provider takes four cache marks at most: these two, the one after a project's context, and the newest message.
    private func instructions(_ pack: ContentPack) -> [JSONValue] {
        let open = app.document.flatMap { document -> Making? in
            guard !document.isEmpty else { return nil }
            return switch document.project.kernel {
            case .openscad: .solids
            case .replicad: .exact
            default: .either
            }
        }
        let explained = makingToExplain(decided: making, open: open)
        let unneeded: [AgentTool] = switch explained {
        case .either: []
        case .solids: [.writeExactModel]
        case .exact: [.lookUpLibrary]
        }
        let ofOneKernel: [AgentTool] = [.lookUpLibrary, .writeExactModel]
        func guides(_ tools: [AgentTool]) -> [String] { tools.compactMap { pack.guides?[$0.rawValue] } }
        let parts = [
            pack.instructions + guides(AgentTool.allCases.filter { !ofOneKernel.contains($0) }),
            guides(ofOneKernel.filter { !unneeded.contains($0) }),
        ]
        return parts.filter { !$0.isEmpty }.map {
            ["type": "text", "text": .string($0.joined(separator: "\n\n")), "cache_control": ["type": "ephemeral"]]
        }
    }

    /// Mark the end of the newest message, so each step of a turn reads the one before from cache.
    private static func marked(_ messages: [JSONValue]) -> [JSONValue] {
        guard case .object(var last) = messages.last, case .array(var blocks) = last["content"], case .object(var block) = blocks.last
        else { return messages }
        block["cache_control"] = ["type": "ephemeral"]
        blocks[blocks.count - 1] = .object(block)
        last["content"] = .array(blocks)
        return messages.dropLast() + [.object(last)]
    }

    /// Earlier turns in words. Neighbouring entries of one role are joined, because the roles must alternate.
    /// What was said to a model on this device stays out of what goes to Tau.
    func history(toTau: Bool) -> [JSONValue] {
        // The newest entry is the request itself, which is sent with the screen.
        let entries = (app.document?.project.chat.dropLast() ?? []).filter { $0.role != .problem && !(toTau && $0.staysHere == true) }.suffix(20)
        var turns: [(role: String, text: String)] = []
        for entry in entries {
            let role = entry.role == .person ? "user" : "assistant"
            // A picture goes with its own request only.
            let text = entry.text + (entry.pictures.map { "\n(They added pictures here: \($0). They are not shown again.)" } ?? "")
            if turns.last?.role == role { turns[turns.count - 1].text += "\n\n" + text } else { turns.append((role, text)) }
        }
        if turns.first?.role == "assistant" { turns.removeFirst() }
        // The request that follows is the person's, so an unanswered one before it is dropped.
        if turns.last?.role == "user" { turns.removeLast() }
        return turns.map { ["role": .string($0.role), "content": [["type": "text", "text": .string($0.text)]]] }
    }
}
