import AVFoundation
import Observation
import os
import Speech

/// Turns speech into text on this device while the person talks, and says when they have finished.
@Observable
final class Dictation {
    enum Phase: Equatable { case idle, preparing, listening }

    private(set) var phase = Phase.idle
    private(set) var transcript = ""
    /// Loudness from 0 to 1, for the moving bars.
    private(set) var level: Float = 0
    var problem: String?

    /// How long a pause ends the request.
    private static let pause = Duration.seconds(1.8)

    @ObservationIgnored private var session: Task<Void, Never>?
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "voice")

    /// Listen until a pause, `finish` or `cancel`. `done` gets the words, unless cancelled or empty.
    func start(done: @escaping (String) -> Void) {
        guard phase == .idle else { return }
        phase = .preparing
        transcript = ""
        problem = nil
        session = Task {
            do {
                try await listen()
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
            if !words.isEmpty { done(words) }
        }
    }

    func cancel() { session?.cancel() }

    /// Send what was said so far.
    func finish() { isFinishing = true }
    @ObservationIgnored private var isFinishing = false

    private nonisolated enum Update: Sendable {
        case words(String, isFinal: Bool)
        case level(Float)
        case tick
    }

    private func listen() async throws {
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

        let (updates, update) = AsyncStream.makeStream(of: Update.self, bufferingPolicy: .bufferingNewest(64))
        let (input, feed) = AsyncStream.makeStream(of: AnalyzerInput.self)
        let engine = AVAudioEngine()
        try Microphone.tap(engine, converting: format, every: 4_096) { buffer, loudness in
            feed.yield(AnalyzerInput(buffer: buffer))
            update.yield(.level(loudness))
        }
        defer {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            feed.finish()
        }
        let analyzer = SpeechAnalyzer(modules: [module.module])
        try await analyzer.start(inputSequence: input)
        engine.prepare()
        try engine.start()
        phase = .listening
        isFinishing = false

        let results = Task { try await module.results { update.yield(.words($0, isFinal: $1)) } }
        let clock = Task { while !Task.isCancelled { try await Task.sleep(for: .milliseconds(200)); update.yield(.tick) } }
        defer {
            results.cancel()
            clock.cancel()
        }
        var settled = ""
        var lastWords = ContinuousClock.now
        do {
            for await item in updates {
                try Task.checkCancellation()
                switch item {
                case .words(let words, let isFinal):
                    transcript = settled + words
                    if isFinal { settled += words }
                    lastWords = .now
                case .level(let loudness): level = loudness
                case .tick:
                    if isFinishing || (!transcript.isEmpty && ContinuousClock.now - lastWords > Self.pause) {
                        await analyzer.cancelAndFinishNow()
                        return
                    }
                }
            }
            try Task.checkCancellation()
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
