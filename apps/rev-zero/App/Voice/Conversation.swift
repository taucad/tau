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
    var isAvailable: Bool { isOffered && !app.models.isPrivate(app.content.pack) }
    /// What is being said, by either side.
    private(set) var caption = ""
    /// Loudness from 0 to 1, for the moving bars.
    private(set) var level: Float = 0
    var problem: String?

    var isOn: Bool { state.phase != .off }
    var isLive: Bool { state.phase == .live }

    private struct Line {
        var role: ChatEntry.Role
        var text: String
    }

    /// Said since the last request, and not yet in the project's conversation.
    @ObservationIgnored private var lines: [Line] = []
    @ObservationIgnored private var speaker: ChatEntry.Role?
    /// Milliseconds into the conversation.
    @ObservationIgnored private var spokenUntil = 0.0
    /// The voice is saying what the project's conversation has already.
    @ObservationIgnored private var isRepeating = false
    /// The request being worked on, and the voice's name for it.
    @ObservationIgnored private var request = ""
    @ObservationIgnored private var errand: String?
    @ObservationIgnored private var isSent = false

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

    /// Hang up and stop what was asked for, because the open project is about to change. Returns once nothing of it is
    /// left that could reach the next project.
    func end() async {
        leave()
        // A newer request may be waiting for the one that stops.
        while state.working, let work {
            work.cancel()
            if isSent { app.agent.stop() }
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
        switch event["type"]?.string {
        case "ready": step(.opened(epoch: epoch))
        case "heard":
            isRepeating = false
            hear(words, from: .person, event)
            Task { [audio] in await audio?.giveWay() }
        case "said": hear(words, from: .assistant, event)
        case "task":
            if let replaced = errand, state.working {
                send(["type": "note", "task": .string(replaced), "text": "Replaced by what they asked after it."])
            }
            errand = event["task"]?.string
            step(.asked(epoch: epoch))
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
        if lines.last?.role == role { lines[lines.count - 1].text += (isNew ? " " : "") + words } else { lines.append(Line(role: role, text: words)) }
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

    // MARK: - The assistant's part

    private func startWork() {
        let earlier = work
        // A request that was stopped half-way is corrected, not forgotten.
        let before = earlier?.isCancelled == true ? request : ""
        work = Task {
            await earlier?.value
            request = before
            // The last words are written down a moment after the voice has understood them.
            for wait in 0..<8 where wait == 0 || (before.isEmpty && !lines.contains { $0.role == .person }) {
                try? await Task.sleep(for: .milliseconds(300))
            }
            // A request that was typed comes first.
            await app.agent.finished()
            request = [before, takeRequest()].filter { !$0.isEmpty }.joined(separator: " ")
            isRepeating = true
            if !Task.isCancelled, !request.isEmpty {
                isSent = true
                app.agent.send(request)
                let progress = Task { await tellProgress() }
                await app.agent.finished()
                progress.cancel()
                isSent = false
            }
            step(.workEnded)
        }
    }

    /// The person's newest words. What was said before them goes into the project's conversation, where the assistant
    /// reads it.
    private func takeRequest() -> String {
        // The voice's “mm-hm” does not end a sentence, but its “how tall?” does.
        var spoken: [Line] = []
        for next in lines where next.role == .person || next.text.count > 12 || next.text.contains("?") {
            if next.role == .person, spoken.last?.role == .person { spoken[spoken.count - 1].text += " " + next.text } else { spoken.append(next) }
        }
        lines = []
        // Without a project there is nowhere to keep it.
        if app.document == nil { return spoken.filter { $0.role == .person }.map(\.text).joined(separator: " ").trimmed }
        guard let last = spoken.lastIndex(where: { $0.role == .person }) else { return "" }
        keep(Array(spoken[..<last]))
        return spoken[last].text.trimmed
    }

    private func keep(_ said: [Line]) {
        lines = []
        for line in said where !line.text.trimmed.isEmpty { app.document?.say(ChatEntry(role: line.role, text: line.text.trimmed)) }
    }

    /// So that the voice can answer “how is it going?”.
    private func tellProgress() async {
        var last = app.agent.progress
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled, app.agent.progress != last else { continue }
            last = app.agent.progress
            if isLive, !last.isEmpty { send(["type": "note", "task": errandName, "text": .string(last)]) }
        }
    }

    private func report() {
        isRepeating = true
        let result = app.agent.problem.map { "It did not work out: \($0)" } ?? app.agent.reply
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
    case limit, quiet, expired, refused, failed

    init(_ reason: String?) {
        self = switch reason {
        case "limit": .limit
        case "quiet": .quiet
        case "expired": .expired
        case "refused": .refused
        default: .failed
        }
    }

    var errorDescription: String? {
        switch self {
        case .limit: "That was all the talking time for today. You can still dictate or type."
        case .quiet: "Nobody spoke for two minutes, so the conversation ended. Tap to talk again."
        case .expired: "The conversation reached its longest time. Tap to go on."
        case .refused: "The voice could not go on with this. You can type instead."
        case .failed: "The conversation was cut off. Your model is safe. Tap to talk again, or type."
        }
    }
}
