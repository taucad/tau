import AVFoundation
import Observation
import os
import RevZeroCore

/// A spoken conversation with the assistant, both ways at once.
///
/// The voice only talks. What it is asked to do goes to `AgentSession`, in the person's own words, exactly as if they
/// had typed it. What may happen when is decided by `talkStep`, which is proved in `core/proofs`; this class only
/// performs the effects.
@Observable
final class Conversation {
    private var state = talkInitial()
    /// Whether Tau offers it to this person just now. Off everywhere until it is switched on in the API.
    private var isOffered = false
    /// Never beside a model that runs on this device: the voice is Tau's, and hears everything.
    var isAvailable: Bool { isOffered && !app.models.isPrivate(app.content.pack, in: app.document?.about) }
    /// What is being said, by either side.
    private(set) var caption = ""
    /// Loudness from 0 to 1, for the moving bars.
    private(set) var level: Float = 0
    var problem: String?
    /// True when `problem` is that the account cannot pay for another minute.
    var needsCredit: Bool { problem != nil && problem == TalkError.credit.errorDescription }

    var isOn: Bool { state.phase != .off }
    var isLive: Bool { state.phase == .live }

    /// Said since the last request, and not yet in the project's conversation.
    @ObservationIgnored private let talked = TalkedWords()
    /// The request being worked on, and the voice's name for it.
    @ObservationIgnored private var request = ""
    @ObservationIgnored private var errand: String?
    @ObservationIgnored private var isSent = false
    /// Nobody waits any more for the request that was sent.
    @ObservationIgnored private var isLetGo = false
    /// What the voice handed over last, while it is not yet known whether it was meant for the app.
    @ObservationIgnored private var offered: (task: String?, judging: Task<Void, Never>)?
    @ObservationIgnored private var passedOver = false

    @ObservationIgnored private var call: Task<Void, Never>?
    @ObservationIgnored private var listening: Task<Void, Never>?
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var line: URLSessionWebSocketTask?
    @ObservationIgnored private var audio: TalkAudio?
    @ObservationIgnored private unowned let app: AppModel
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "talk")

    init(app: AppModel) { self.app = app }

    // MARK: - What the person does

    /// Start, or hang up.
    func press() {
        let company = voiceRecipient()
        guard isOn || requestGoes(isNamed: true, isAllowed: app.models.allowed.contains(company)) == .goes else { return app.agent.askPermission(for: company) }
        step(.pressed)
    }

    /// Hang up, because the app leaves the screen.
    func leave() { step(.left) }

    /// Hang up, because the open project is about to change. Returns once nothing of it is left that could reach the next
    /// project.
    /// - Parameter goesOn: What was asked for goes on without the voice. Otherwise it is stopped.
    func end(goesOn: Bool) async {
        isLetGo = goesOn
        defer { isLetGo = false }
        leave()
        // A newer request may be waiting for the one that stops.
        while state.working, let work {
            work.cancel()
            if isSent, !goesOn { app.agent.stop() }
            await work.value
        }
    }

    /// Ask whether the button has anything behind it.
    func refresh() async {
        guard app.account.isSignedIn, app.content.pack.conversation != nil else { return isOffered = false }
        do {
            var request = URLRequest(url: Self.address)
            request.setValue("Bearer \(try await app.account.accessToken())", forHTTPHeaderField: "Authorization")
            let (data, _) = try await URLSession.shared.data(for: request)
            isOffered = try JSONDecoder().decode(JSONValue.self, from: data)["available"]?.bool ?? false
        } catch {
            log.notice("Conversation not offered: \(error, privacy: .public)")
            isOffered = false
        }
    }

    // MARK: - Effects

    private func step(_ event: TalkEvent) {
        // Nobody is left to say it again, so what was not judged yet counts as a request.
        switch event {
        case .pressed, .left, .lost: settle(elsewhere: nil)
        case .opened, .asked, .workEnded: break
        }
        let result = talkStep(state: state, event: event)
        state = result.next
        switch result.effect {
        case .none: break
        case .open(let epoch): open(epoch)
        case .listen: listen()
        case .close: close()
        case .work: startWork()
        case .stopWork:
            work?.cancel()
            if isSent { app.agent.stop() }
        case .report: report()
        }
        // What was only talked about belongs to the conversation too.
        if !isOn, !state.working { keep(talked.takeRest()) }
    }

    private func open(_ epoch: UInt64) {
        app.agent.putAway()
        problem = nil
        caption = ""
        talked.begin()
        Host.isKeptAwake = true
        let earlier = call
        call = Task {
            await earlier?.value
            do {
                guard await AVAudioApplication.requestRecordPermission() else { throw DictationError.noMicrophone }
                try await converse(epoch)
            } catch is CancellationError {
            } catch {
                if !Task.isCancelled {
                    log.error("Conversation stopped: \(error, privacy: .public)")
                    problem = message(for: error)
                    if needsCredit { app.credit.refused(needs: nil) }
                }
            }
            listening?.cancel()
            await listening?.value
            await audio?.stop()
            (listening, audio, line, level) = (nil, nil, nil, 0)
            step(.lost(epoch: epoch))
            // Not here: this task is cancelled when the person hangs up.
            Task { await refresh() }
        }
    }

    private func close() {
        Host.isKeptAwake = false
        listening?.cancel()
        call?.cancel()
        caption = ""
    }

    /// Until either side hangs up.
    private func converse(_ epoch: UInt64) async throws {
        for attempt: UInt32 in 0... {
            let token = try await app.account.accessToken()
            try Task.checkCancellation()
            var request = URLRequest(url: Self.socket)
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            let socket = URLSession.shared.webSocketTask(with: request)
            line = socket
            socket.resume()
            defer { socket.cancel(with: .normalClosure, reason: nil) }
            do {
                return try await withTaskCancellationHandler {
                    send(start)
                    while true {
                        switch try await socket.receive() {
                        case .data(let speech): await audio?.play(speech)
                        case .string(let text): try take(JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)), epoch)
                        @unknown default: break
                        }
                    }
                } onCancel: {
                    socket.cancel(with: .normalClosure, reason: nil)
                }
            } catch {
                try Task.checkCancellation()
                let code = socket.closeCode.rawValue
                switch code {
                case _ where renewsSignIn(status: UInt32(clamping: code), attempt: attempt): app.account.reject(token)
                case 4401: throw AccountError.signedOut
                case 4403: throw TalkError.limit
                default: throw error is TalkError ? error : TalkError.failed
                }
            }
        }
    }

    /// One event from Tau.
    private func take(_ event: JSONValue, _ epoch: UInt64) throws {
        switch event["type"]?.string {
        case "ready": step(.opened(epoch: epoch))
        case "heard":
            guard hear(event, from: .person) else { break }
            Task { [audio] in await audio?.giveWay() }
        case "said": _ = hear(event, from: .assistant)
        case "task": consider(event["task"]?.string, epoch)
        case "ended": throw TalkError(event["reason"]?.string)
        default: break
        }
    }

    /// Whether it is being said now.
    private func hear(_ event: JSONValue, from speaker: Speaker) -> Bool {
        let now = talked.hear(words: event["text"]?.string ?? "", speaker: speaker, from: event["from"]?.number, to: event["to"]?.number)
        if let now { caption = now }
        return now != nil
    }

    private func listen() {
        let audio = TalkAudio()
        self.audio = audio
        let epoch = state.epoch
        listening = Task {
            let levels = Task { for await loudness in audio.loudness { level = loudness } }
            // The engine stops when headphones come or go. A phone call ends the conversation.
            let changes = Task {
                for await _ in NotificationCenter.default.notifications(named: .AVAudioEngineConfigurationChange).map({ _ in true }) {
                    do { try await audio.resume() } catch { step(.lost(epoch: epoch)) }
                }
            }
            let calls = Task {
                #if os(iOS)
                for await _ in NotificationCenter.default.notifications(named: AVAudioSession.interruptionNotification).map({ _ in true }) {
                    step(.lost(epoch: epoch))
                }
                #endif
            }
            defer {
                levels.cancel()
                changes.cancel()
                calls.cancel()
            }
            do {
                for await sound in try await audio.start() { try await line?.send(.data(sound)) }
            } catch {
                guard !Task.isCancelled else { return }
                log.error("Microphone stopped: \(error, privacy: .public)")
                problem = message(for: DictationError.unavailable)
                step(.lost(epoch: epoch))
            }
        }
    }

    // MARK: - Meant for the app or not

    /// The voice hands something over. It also hears what is said to others in the room, and that must neither start
    /// work nor stop the work that goes on.
    private func consider(_ task: String?, _ epoch: UInt64) {
        guard isLive, epoch == state.epoch else { return }
        // The newest one is judged with everything said until then.
        if let offered {
            offered.judging.cancel()
            tell(offered.task, Self.replaced)
        }
        offered = (task, Task {
            // The last words are written down a moment after the voice has understood them.
            for wait in 0..<8 where wait == 0 || (!state.working && !talked.newest().hasPerson) {
                try? await Task.sleep(for: .milliseconds(300))
            }
            guard !Task.isCancelled else { return }
            let newest = talked.newest()
            let elsewhere = await Heard.elsewhere(newest.words, after: newest.before, project: app.document?.project.name, measurements: app.measurements)
            guard !Task.isCancelled else { return }
            settle(elsewhere: elsewhere)
        })
    }

    private func settle(elsewhere: UInt32?) {
        guard let (task, judging) = offered else { return }
        judging.cancel()
        offered = nil
        if heeds(elsewhere: elsewhere, passedOverLast: passedOver) {
            passedOver = false
            if errand != nil, state.working { tell(errand, Self.replaced) }
            errand = task
            step(.asked(epoch: state.epoch))
        } else {
            passedOver = true
            talked.passOver()
            tell(task, "That was said to somebody else, so nothing was done. If you said that you would do it, say in a few words that you leave it. Otherwise stay quiet and go on listening.")
        }
    }

    private static let replaced = "Replaced by what they asked after it."

    private func tell(_ task: String?, _ words: String) {
        send(["type": "note", "task": task.map { .string($0) } ?? .null, "text": .string(words)])
    }

    // MARK: - The assistant's part

    private func startWork() {
        let earlier = work
        // A request that was stopped half-way is corrected, not forgotten.
        let before = earlier?.isCancelled == true ? request : ""
        work = Task {
            await earlier?.value
            request = before
            let agent = app.agent
            // A request that was typed comes first.
            await wait(for: agent)
            request = [before, takeRequest()].filter { !$0.isEmpty }.joined(separator: " ")
            talked.repeats()
            if !Task.isCancelled, !request.isEmpty {
                isSent = true
                agent.send(request)
                let progress = Task { await tellProgress() }
                await wait(for: agent)
                progress.cancel()
                isSent = false
            }
            step(.workEnded)
        }
    }

    /// Until its work is over, also after a stop, or until it goes on without the voice.
    private func wait(for agent: AgentSession) async {
        while agent.isWorking, !isLetGo {
            if Task.isCancelled { return await agent.finished() }
            try? await Task.sleep(for: .milliseconds(100))
        }
    }

    /// The person's newest words. What was said before them goes into the project's conversation, where the assistant
    /// reads it.
    private func takeRequest() -> String {
        let asked = talked.takeRequest(hasProject: app.document != nil)
        keep(asked.before)
        return asked.words
    }

    private func keep(_ said: [TalkedLine]) {
        for line in said {
            let isVoice = line.speaker == .assistant
            app.document?.say(ChatEntry(role: isVoice ? .assistant : .person, text: line.text, author: isVoice ? ChatEntry.voice : nil))
        }
    }

    /// So that the voice can answer “how is it going?”.
    private func tellProgress() async {
        var last = app.agent.progress
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled, app.agent.progress != last else { continue }
            last = app.agent.progress
            if isLive, !last.isEmpty { tell(errand, last) }
        }
    }

    private func report() {
        talked.repeats()
        let result = app.agent.problem.map { "It did not work out: \($0)" } ?? formulasAloud(words: app.agent.reply.withoutSessionLinks)
        let words = request.isEmpty ? "The request was not heard. Ask them to say it again."
            : result.isEmpty ? "It was stopped before it was finished." : result
        send(["type": "say", "task": errandName, "text": .string(String(words.prefix(1_500)))])
        errand = nil
        // It is being said, so the card over the bar need not.
        if app.agent.problem == nil { app.agent.putAway() }
    }

    private var errandName: JSONValue { if let errand { .string(errand) } else { .null } }

    // MARK: - Wire

    private static let address = Configuration.api.appending(path: "v1/voice/conversation")
    private static let socket: URL = {
        var parts = URLComponents(url: address, resolvingAgainstBaseURL: false)
        parts?.scheme = "wss"
        return parts?.url ?? address
    }()

    private var start: JSONValue {
        let chat = (app.document?.project.chat ?? []).filter { $0.role != .problem && $0.staysHere != true && !$0.text.isEmpty }.suffix(20)
        let place = app.document.map { "The project “\($0.project.name)” is open.\n\($0.summary(withSource: false).prefix(6_000))" }
            ?? "The person is at the start of something new. No project is open."
        return [
            "type": "start",
            "instructions": .string(((app.content.pack.conversation ?? []) + [place]).joined(separator: "\n\n")),
            "history": .array(chat.map {
                ["role": .string($0.role == .person ? "user" : "assistant"), "text": .string(String($0.text.prefix(4_000)))]
            }),
        ]
    }

    private func send(_ command: JSONValue) {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        guard let data = try? encoder.encode(command) else { return }
        let text = String(decoding: data, as: UTF8.self)
        #if DEBUG
        if Demo.view?.hasPrefix("talk") == true { return print("talk: \(text)") } // lint: allow read by CI
        #endif
        line?.send(.string(text)) { @Sendable _ in }
    }

    #if DEBUG
    /// Tau's side of a conversation, played without a connection or a microphone.
    func play(_ events: [JSONValue]) {
        if !isOn { state = TalkState(phase: .live, epoch: 1, working: false, waiting: false) }
        level = 0.7
        for event in events { try? take(event, state.epoch) }
    }
    #endif
}

/// Why a conversation ended by itself.
nonisolated enum TalkError: LocalizedError {
    case limit, credit, quiet, expired, refused, failed

    init(_ reason: String?) {
        self = switch reason {
        case "limit": .limit
        case "credit": .credit
        case "quiet": .quiet
        case "expired": .expired
        case "refused": .refused
        default: .failed
        }
    }

    var errorDescription: String? {
        switch self {
        case .limit: "That was all the talking time for today. You can still dictate or type."
        case .credit: "There is not enough credit left to talk. You can still dictate."
        case .quiet: "Nobody spoke for two minutes, so the conversation ended. \(ThisDevice.tap) to talk again."
        case .expired: "The conversation reached its longest time. \(ThisDevice.tap) to go on."
        case .refused: "The voice could not go on with this. You can type instead."
        case .failed: "The conversation was cut off. Your model is safe. \(ThisDevice.tap) to talk again, or type."
        }
    }
}
