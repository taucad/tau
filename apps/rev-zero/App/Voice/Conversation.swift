import AVFoundation
import Observation
import os
import RevZeroCore
import UIKit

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
    var isAvailable: Bool { isOffered && !app.models.isPrivate(app.content.pack, in: app.document?.project) }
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
    @ObservationIgnored private var spoken = Spoken()
    private var lines: [Spoken.Line] {
        get { spoken.lines }
        set { spoken.lines = newValue }
    }
    @ObservationIgnored private var speaker: ChatEntry.Role?
    /// Milliseconds into the conversation.
    @ObservationIgnored private var spokenUntil = 0.0
    /// The voice is saying what the project's conversation has already.
    @ObservationIgnored private var isRepeating = false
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
        guard isOn || app.models.allowed.contains(Sending.voiceRecipient) else { return app.agent.askPermission(for: Sending.voiceRecipient) }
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
        if !isOn, !state.working { keep(lines) }
    }

    private func open(_ epoch: UInt64) {
        app.agent.dismiss()
        problem = nil
        caption = ""
        (speaker, spokenUntil) = (nil, 0)
        UIApplication.shared.isIdleTimerDisabled = true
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
        UIApplication.shared.isIdleTimerDisabled = false
        listening?.cancel()
        call?.cancel()
        caption = ""
    }

    /// Until either side hangs up.
    private func converse(_ epoch: UInt64) async throws {
        // One retry, for an access token that ended early.
        for attempt in 0... {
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
                switch socket.closeCode.rawValue {
                case 4401 where attempt == 0: app.account.reject(token)
                case 4401: throw AccountError.signedOut
                case 4403: throw TalkError.limit
                default: throw error is TalkError ? error : TalkError.failed
                }
            }
        }
    }

    /// One event from Tau.
    private func take(_ event: JSONValue, _ epoch: UInt64) throws {
        let words = event["text"]?.string ?? ""
        let start = event["from"]?.number ?? 0
        switch event["type"]?.string {
        case "ready": step(.opened(epoch: epoch))
        case "heard":
            guard spoken.isNow(words, from: .person, at: start) else { break }
            isRepeating = false
            hear(words, from: .person, event)
            Task { [audio] in await audio?.giveWay() }
        case "said":
            guard spoken.isNow(words, from: .assistant, at: start) else { break }
            hear(words, from: .assistant, event)
        case "task": consider(event["task"]?.string, epoch)
        case "ended": throw TalkError(event["reason"]?.string)
        default: break
        }
    }

    private func hear(_ words: String, from role: ChatEntry.Role, _ event: JSONValue) {
        // A second of quiet ends what was being said. The next words stand by themselves, with a space before them.
        let isNew = speaker != role || (event["from"]?.number ?? 0) - spokenUntil > 1_000
        spokenUntil = event["to"]?.number ?? spokenUntil
        caption = isNew ? words : caption + words
        speaker = role
        guard role == .person || !isRepeating else { return }
        spoken.add(words, from: role, at: event["from"]?.number ?? 0, isNew: isNew)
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
                for await _ in NotificationCenter.default.notifications(named: AVAudioSession.interruptionNotification).map({ _ in true }) {
                    step(.lost(epoch: epoch))
                }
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
            for wait in 0..<8 where wait == 0 || (!state.working && !lines.contains { $0.role == .person }) {
                try? await Task.sleep(for: .milliseconds(300))
            }
            guard !Task.isCancelled else { return }
            let start = newest
            let words = lines[start...].filter { $0.role == .person }.map(\.text.trimmed).joined(separator: " ")
            let last = lines[..<start].last?.text.trimmed
            let elsewhere = await Heard.elsewhere(words, after: last, project: app.document?.project.name, measurements: app.measurements)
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
            lines.removeSubrange(newest...)
            // What the voice says to this is not part of the project's conversation.
            isRepeating = true
            tell(task, "That was said to somebody else, so nothing was done. If you said that you would do it, say in a few words that you leave it. Otherwise stay quiet and go on listening.")
        }
    }

    /// Where the person's newest words begin.
    private var newest: Int {
        let end = lines.lastIndex { $0.role == .person } ?? lines.endIndex
        return lines[..<end].lastIndex { $0.role == .assistant && $0.isWhole }.map { $0 + 1 } ?? 0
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
            isRepeating = true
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
        var said: [Spoken.Line] = []
        for next in lines where next.isWhole {
            if next.role == .person, said.last?.role == .person { said[said.count - 1].text += " " + next.text } else { said.append(next) }
        }
        lines = []
        // Without a project there is nowhere to keep it.
        if app.document == nil { return said.filter { $0.role == .person }.map(\.text).joined(separator: " ").trimmed }
        guard let last = said.lastIndex(where: { $0.role == .person }) else { return "" }
        keep(Array(said[..<last]))
        return said[last].text.trimmed
    }

    private func keep(_ said: [Spoken.Line]) {
        lines = []
        for line in said where !line.text.trimmed.isEmpty {
            app.document?.say(ChatEntry(role: line.role, text: line.text.trimmed, author: line.role == .assistant ? ChatEntry.voice : nil))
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
        isRepeating = true
        let result = app.agent.problem.map { "It did not work out: \($0)" } ?? app.agent.reply.withoutSessionLinks
        let words = request.isEmpty ? "The request was not heard. Ask them to say it again."
            : result.isEmpty ? "It was stopped before it was finished." : result
        send(["type": "say", "task": errandName, "text": .string(String(words.prefix(1_500)))])
        errand = nil
        // It is being said, so the card over the bar need not.
        if app.agent.problem == nil { app.agent.dismiss() }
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

private nonisolated extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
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
        case .quiet: "Nobody spoke for two minutes, so the conversation ended. Tap to talk again."
        case .expired: "The conversation reached its longest time. Tap to go on."
        case .refused: "The voice could not go on with this. You can type instead."
        case .failed: "The conversation was cut off. Your model is safe. Tap to talk again, or type."
        }
    }
}
