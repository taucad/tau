import AVFoundation
import Observation
import os
import RevZeroCore
import Speech
import UIKit

/// Turns speech into text on this device until the person ends it, with a tap or a spoken command. A pause never does.
///
/// Words are written down a moment after they are said. `dictationStep`, which is proved in `core/proofs`, decides what
/// becomes of them; this class only does it.
@Observable
final class Dictation {
    enum Phase: Equatable { case idle, preparing, listening, finishing }

    private(set) var phase = Phase.idle
    private(set) var transcript = ""
    /// The thread that is spoken to. `nil` is the project's assistant.
    private var listener: ObjectIdentifier?
    /// Loudness from 0 to 1, for the moving bars.
    private(set) var level: Float = 0
    var problem: String?

    func phase(for listener: ObjectIdentifier?) -> Phase { listener == self.listener ? phase : .idle }
    func problem(for listener: ObjectIdentifier?) -> String? { listener == self.listener ? problem : nil }

    /// A command counts when nothing follows it for this long. In the middle of a sentence it is only words.
    private static let afterCommand = Duration.seconds(1)
    /// Whoever presses send is often still on the last syllable, and the microphone hands over its sound in pieces.
    private static let tail = Duration.milliseconds(300)
    /// How long to wait for words that do not come.
    private static let patience = Duration.seconds(8)

    @ObservationIgnored private var session: Task<Void, Never>?
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "voice")

    /// Listen until `finish`, `stop`, `cancel` or a spoken command. `done` gets the words, unless cancelled or empty, and
    /// whether to send them. If not, they are the person's to read and change.
    func start(for listener: ObjectIdentifier? = nil, done: @escaping (String, _ sends: Bool) -> Void) {
        guard phase == .idle else { return }
        self.listener = listener
        phase = .preparing
        transcript = ""
        problem = nil
        // A person who thinks for a while does not touch the screen.
        UIApplication.shared.isIdleTimerDisabled = true
        session = Task {
            var sends = false
            do {
                sends = try await listen()
            } catch is CancellationError {
                transcript = ""
            } catch {
                log.error("Dictation stopped: \(error, privacy: .public)")
                problem = message(for: error)
                transcript = ""
            }
            UIApplication.shared.isIdleTimerDisabled = false
            phase = .idle
            level = 0
            let words = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
            if !words.isEmpty { done(words, sends) }
        }
    }

    func cancel() { session?.cancel() }

    /// Send what was said so far, once all of it is written down.
    func finish() {
        guard phase == .listening else { return }
        phase = .finishing
        finishedAt = .now
    }
    @ObservationIgnored private var finishedAt = ContinuousClock.now

    /// Keep what was said so far, for the person to go on with. The app is being left.
    func stop() { isStopped = true }
    @ObservationIgnored private var isStopped = false

    private nonisolated enum Update: Sendable {
        case words(String, isFinal: Bool)
        case level(Float)
        case tick
        /// Nothing more can come.
        case written
        case broke
    }

    /// Whether to send the words.
    private func listen() async throws -> Bool {
        guard await AVAudioApplication.requestRecordPermission() else {
            throw DictationError.noMicrophone
        }
        let module = try await Self.transcriber()
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [module.module]) {
            try await request.downloadAndInstall()
        }
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module.module]) else {
            throw DictationError.unavailable
        }

        let audio = AVAudioSession.sharedInstance()
        try audio.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .defaultToSpeaker])
        try audio.setActive(true)
        defer { try? audio.setActive(false, options: .notifyOthersOnDeactivation) }

        let (updates, update) = AsyncStream.makeStream(of: Update.self)
        let (input, feed) = AsyncStream.makeStream(of: AnalyzerInput.self)
        let engine = AVAudioEngine()
        try Microphone.tap(engine, converting: format, every: 4_096) { buffer, loudness in
            feed.yield(AnalyzerInput(buffer: buffer))
            update.yield(.level(loudness))
        }
        func close() {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            feed.finish()
        }
        defer { close() }
        let analyzer = SpeechAnalyzer(modules: [module.module])
        try await analyzer.start(inputSequence: input)
        engine.prepare()
        try engine.start()
        phase = .listening
        isStopped = false

        let results = Task { [log] in
            do {
                try await module.results { update.yield(.words($0, isFinal: $1)) }
                update.yield(.written)
            } catch {
                log.error("The recogniser stopped: \(error, privacy: .public)")
                update.yield(.broke)
            }
        }
        let clock = Task { while !Task.isCancelled { try await Task.sleep(for: .milliseconds(100)); update.yield(.tick) } }
        var writing: Task<Void, Never>?
        defer {
            results.cancel()
            clock.cancel()
            writing?.cancel()
        }

        var state = DictationState(stage: .listening, hasWords: false)
        var settled = ""
        /// Without the command at their end.
        var said = Dictated(words: "", command: nil)
        var isClosing = false
        var lastChange = ContinuousClock.now
        do {
            for await item in updates {
                try Task.checkCancellation()
                let event: DictationEvent
                switch item {
                case .words(let words, let isFinal):
                    let earlier = transcript
                    transcript = settled + words
                    if isFinal { settled += words }
                    guard transcript != earlier else { continue }
                    lastChange = .now
                    said = dictated(said: transcript)
                    guard said.words.contains(where: { $0.isLetter || $0.isNumber }) else { continue }
                    event = .words
                case .level(let loudness):
                    if !isClosing { level = loudness }
                    continue
                case .tick:
                    let quiet = ContinuousClock.now - lastChange
                    if isClosing {
                        guard quiet > Self.patience else { continue }
                        event = .quiet
                    } else if phase == .finishing {
                        guard ContinuousClock.now - finishedAt > Self.tail else { continue }
                        event = .close(why: .pressed)
                    } else if isStopped || !engine.isRunning {
                        // A call, or another microphone, stops the engine, and nothing would be heard from then on.
                        event = .close(why: .stopped)
                    } else if let command = said.command, quiet > Self.afterCommand {
                        event = .close(why: command)
                    } else { continue }
                case .written: event = .written(saysSend: said.command == .saidSend)
                case .broke: event = .broke
                }
                let step = dictationStep(state: state, event: event)
                state = step.next
                switch step.effect {
                case .none: break
                case .close:
                    phase = .finishing
                    isClosing = true
                    level = 0
                    lastChange = .now
                    close()
                    // The results end after the last word, which is `written`.
                    writing = Task {
                        do { try await analyzer.finalizeAndFinishThroughEndOfInput() } catch { update.yield(.broke) }
                    }
                case .send, .keep:
                    transcript = said.words
                    return step.effect == .send
                case .review:
                    await analyzer.cancelAndFinishNow()
                    transcript = said.words
                    problem = "The last words may be missing. Check the text, then send it."
                    return false
                case .drop:
                    transcript = ""
                    return false
                }
            }
            throw CancellationError()
        } catch {
            await analyzer.cancelAndFinishNow()
            throw error
        }
    }

    /// The newer transcriber where the hardware has it, the system dictation model elsewhere.
    private static func transcriber() async throws -> Transcriber {
        if SpeechTranscriber.isAvailable, let locale = await SpeechTranscriber.supportedLocale(equivalentTo: .current) {
            return .speech(SpeechTranscriber(
                locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: []
            ))
        }
        if let locale = await DictationTranscriber.supportedLocale(equivalentTo: .current) {
            return .dictation(DictationTranscriber(locale: locale, preset: .progressiveLongDictation))
        }
        throw DictationError.unavailable
    }
}

nonisolated enum DictationError: LocalizedError {
    case noMicrophone, unavailable

    var errorDescription: String? {
        switch self {
        case .noMicrophone: "Allow the microphone in Settings to talk to Rev0, or type instead."
        case .unavailable: "Speech is not available in your language on this device. You can type instead."
        }
    }
}

/// The two on-device recognisers behind one face.
private nonisolated enum Transcriber: Sendable {
    case speech(SpeechTranscriber)
    case dictation(DictationTranscriber)

    var module: any SpeechModule {
        switch self {
        case .speech(let module): module
        case .dictation(let module): module
        }
    }

    func results(_ take: @Sendable (String, Bool) -> Void) async throws {
        switch self {
        case .speech(let module):
            for try await result in module.results { take(String(result.text.characters), result.isFinal) }
        case .dictation(let module):
            for try await result in module.results { take(String(result.text.characters), result.isFinal) }
        }
    }
}
