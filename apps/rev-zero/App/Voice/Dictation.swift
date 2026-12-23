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
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.tau.revzero", category: "voice")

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
        try Self.tap(engine, converting: format, into: feed, levels: update)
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

    /// Runs on the audio thread, so it touches nothing but what it is given.
    private nonisolated static func tap(
        _ engine: AVAudioEngine, converting format: AVAudioFormat,
        into feed: AsyncStream<AnalyzerInput>.Continuation, levels: AsyncStream<Update>.Continuation
    ) throws {
        let native = engine.inputNode.outputFormat(forBus: 0)
        guard native.sampleRate > 0, let made = AVAudioConverter(from: native, to: format) else { throw DictationError.noMicrophone }
        // The tap is this converter's only user, and the audio thread calls it one buffer at a time.
        nonisolated(unsafe) let converter = made // lint: allow confined to the audio tap
        converter.primeMethod = .none
        engine.inputNode.installTap(onBus: 0, bufferSize: 4_096, format: native) { @Sendable buffer, _ in
            let capacity = AVAudioFrameCount((Double(buffer.frameLength) * format.sampleRate / native.sampleRate).rounded(.up)) + 16
            guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
            nonisolated(unsafe) var pending: AVAudioPCMBuffer? = buffer // lint: allow the block below runs before convert returns
            var failure: NSError?
            converter.convert(to: converted, error: &failure) { _, status in
                status.pointee = pending == nil ? .noDataNow : .haveData
                defer { pending = nil }
                return pending
            }
            if failure == nil, converted.frameLength > 0 { feed.yield(AnalyzerInput(buffer: converted)) }
            levels.yield(.level(loudness(of: buffer)))
        }
    }

    private nonisolated static func loudness(of buffer: AVAudioPCMBuffer) -> Float {
        guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
        var sum: Float = 0
        for index in 0..<Int(buffer.frameLength) { sum += samples[index] * samples[index] }
        let decibels = 10 * log10(max(sum / Float(buffer.frameLength), 1e-7))
        return min(max((decibels + 50) / 40, 0), 1)
    }
}

nonisolated enum DictationError: LocalizedError {
    case noMicrophone, unavailable

    var errorDescription: String? {
        switch self {
        case .noMicrophone: "Allow the microphone in Settings to talk to Rev Zero, or type instead."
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
