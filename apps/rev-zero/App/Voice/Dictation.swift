import AVFoundation
import Observation
import os
import RevZeroCore
import Speech

/// Turns speech into text on this device while the person talks, and says when they have finished.
///
/// Words are written down a moment after they are said. `dictationStep`, which is proved in `core/proofs`, decides when
/// they go; this class only does it.
@Observable
final class Dictation {
    enum Phase: Equatable { case idle, preparing, listening, finishing }

    private(set) var phase = Phase.idle
    private(set) var transcript = ""
    /// Loudness from 0 to 1, for the moving bars.
    private(set) var level: Float = 0
    var problem: String?

    /// How long a pause ends the request.
    private static let pause = Duration.seconds(1.8)
    /// Whoever presses send is often still on the last syllable, and the microphone hands over its sound in pieces.
    private static let tail = Duration.milliseconds(300)
    /// How long to wait for words that do not come.
    private static let patience = Duration.seconds(8)

    @ObservationIgnored private var session: Task<Void, Never>?
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "voice")

    /// Listen until a pause, `finish` or `cancel`. `done` gets the words, unless cancelled or empty, and whether they are
    /// all that was said. If not, the person should read them first.
    func start(done: @escaping (String, _ isWhole: Bool) -> Void) {
        guard phase == .idle else { return }
        phase = .preparing
        transcript = ""
        problem = nil
        session = Task {
            var isWhole = true
            do {
                isWhole = try await listen()
                if !isWhole { problem = "The last words may be missing. Check the text, then send it." }
            } catch is CancellationError {
                transcript = ""
            } catch {
                log.error("Dictation stopped: \(error, privacy: .public)")
                problem = message(for: error)
                transcript = ""
            }
            phase = .idle
            level = 0
            let words = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
            if !words.isEmpty { done(words, isWhole) }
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

    private nonisolated enum Update: Sendable {
        case words(String, isFinal: Bool)
        case level(Float)
        case tick
        /// What the recogniser says about its work.
        case event(DictationEvent)
    }

    /// Whether the words are all that was said.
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

        let results = Task { [log] in
            do {
                try await module.results { update.yield(.words($0, isFinal: $1)) }
                update.yield(.event(.written))
            } catch {
                log.error("The recogniser stopped: \(error, privacy: .public)")
                update.yield(.event(.broke))
            }
        }
        let clock = Task { while !Task.isCancelled { try await Task.sleep(for: .milliseconds(100)); update.yield(.tick) } }
        var writing: Task<Void, Never>?
        defer {
            results.cancel()
            clock.cancel()
            writing?.cancel()
        }

        var state = DictationState(stage: .listening, hasWords: false, saidMore: false)
        var settled = ""
        /// The most letters there were. The recogniser also rewrites what it has, and that is not more speech.
        var most = 0
        var lastChange = ContinuousClock.now
        do {
            for await item in updates {
                try Task.checkCancellation()
                let event: DictationEvent
                switch item {
                case .words(let words, let isFinal):
                    transcript = settled + words
                    if isFinal { settled += words }
                    let letters = transcript.count(where: { $0.isLetter || $0.isNumber })
                    guard letters > most else { continue }
                    most = letters
                    lastChange = .now
                    event = .words
                case .level(let loudness):
                    if state.stage != .closing { level = loudness }
                    continue
                case .tick:
                    let quiet = ContinuousClock.now - lastChange
                    if phase == .finishing, state.stage != .closing {
                        guard ContinuousClock.now - finishedAt > Self.tail else { continue }
                        event = .send
                    } else if state.stage == .listening, quiet > Self.pause {
                        event = .paused
                    } else if state.stage != .listening, quiet > Self.patience {
                        event = .broke
                    } else { continue }
                case .event(let said): event = said
                }
                let step = dictationStep(state: state, event: event)
                state = step.next
                switch step.effect {
                case .none: break
                case .catchUp:
                    lastChange = .now
                    writing = Task {
                        // Whatever goes wrong here shows again when the microphone closes, and counts there.
                        try? await analyzer.finalize(through: nil)
                        // The words are published by now and arrive here in a moment.
                        try? await Task.sleep(for: .milliseconds(200))
                        update.yield(.event(.caughtUp))
                    }
                case .close:
                    phase = .finishing
                    level = 0
                    lastChange = .now
                    close()
                    // The results end after the last word, which is `written`.
                    writing = Task {
                        do { try await analyzer.finalizeAndFinishThroughEndOfInput() } catch { update.yield(.event(.broke)) }
                    }
                case .send: return true
                case .drop:
                    transcript = ""
                    return true
                case .review:
                    await analyzer.cancelAndFinishNow()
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
            return .dictation(DictationTranscriber(locale: locale, preset: .progressiveShortDictation))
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
