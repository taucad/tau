import AVFoundation

/// The sound of a conversation, both ways at once: the microphone without the speaker's echo, and the voice.
///
/// One for each conversation. An actor, because starting the system's echo removal takes long enough to be seen.
actor TalkAudio {
    /// Mono, 16 bits, in both directions.
    static let rate = 24_000.0
    /// Seconds kept back before speech starts, so that an uneven connection does not break it up.
    private static let cushion = 0.12
    /// Seconds waiting to be played above which pauses are left out, until the voice has caught up.
    private static let late = 0.4
    /// Seconds waiting above which the rest is dropped once the person speaks.
    private static let stale = 1.0

    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private var isOn = false
    /// Frames handed to the player and not yet heard.
    private var waiting = 0
    private var isGathering = false
    private var microphone: AsyncStream<Data>.Continuation?
    private let levels: AsyncStream<Float>.Continuation
    /// The louder of the two sides, from 0 to 1.
    nonisolated let loudness: AsyncStream<Float>

    init() { (loudness, levels) = AsyncStream.makeStream(of: Float.self, bufferingPolicy: .bufferingNewest(1)) }

    /// Switch the microphone on. What it hears comes out in small pieces, silence included.
    func start() throws -> AsyncStream<Data> {
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try session.setPreferredIOBufferDuration(0.01)
        try session.setActive(true)
        #endif
        isOn = true
        try engine.inputNode.setVoiceProcessingEnabled(true)
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: AVAudioFormat(standardFormatWithSampleRate: Self.rate, channels: 1))
        // A quarter of a minute is more than a connection can lag and still be of use.
        let (pieces, feed) = AsyncStream.makeStream(of: Data.self, bufferingPolicy: .bufferingNewest(700))
        microphone = feed
        try listen(into: feed)
        return pieces
    }

    /// Headphones came or went, which stops the engine.
    func resume() throws {
        guard isOn, !engine.isRunning, let microphone else { return }
        engine.inputNode.removeTap(onBus: 0)
        try listen(into: microphone)
        if waiting > 0 { player.play() }
    }

    private func listen(into feed: AsyncStream<Data>.Continuation) throws {
        guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Self.rate, channels: 1, interleaved: true) else {
            throw DictationError.unavailable
        }
        try Microphone.tap(engine, converting: format, every: 960) { [levels] buffer, loudness in
            guard let samples = buffer.int16ChannelData?[0] else { return }
            feed.yield(Data(bytes: samples, count: Int(buffer.frameLength) * MemoryLayout<Int16>.size))
            levels.yield(loudness)
        }
        engine.prepare()
        try engine.start()
    }

    /// Say this after what is waiting.
    func play(_ speech: Data) {
        let count = speech.count / MemoryLayout<Int16>.size
        guard isOn, engine.isRunning, count > 0,
              let format = AVAudioFormat(standardFormatWithSampleRate: Self.rate, channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
              let samples = buffer.floatChannelData?[0]
        else { return }
        buffer.frameLength = AVAudioFrameCount(count)
        speech.withUnsafeBytes { bytes in
            for index in 0..<count {
                samples[index] = Float(Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))) / 32_768
            }
        }
        let loudness = Microphone.loudness(of: buffer)
        if loudness == 0, delay > Self.late { return }
        levels.yield(loudness)
        waiting += count
        // Called for every piece, also when the player is stopped, so nothing keeps this alive.
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { @Sendable _ in
            Task { await self.played(count) }
        }
        guard !player.isPlaying, !isGathering else { return }
        isGathering = true
        Task {
            try? await Task.sleep(for: .seconds(Self.cushion))
            begin()
        }
    }

    private func begin() {
        isGathering = false
        if isOn, engine.isRunning { player.play() }
    }

    /// The person speaks: do not finish what is long past. The voice itself decides when to stop.
    func giveWay() {
        guard isOn, delay > Self.stale else { return }
        player.stop()
    }

    func stop() {
        guard isOn else { return }
        isOn = false
        microphone?.finish()
        microphone = nil
        engine.inputNode.removeTap(onBus: 0)
        player.stop()
        engine.stop()
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
        levels.finish()
    }

    private var delay: Double { Double(waiting) / Self.rate }

    private func played(_ count: Int) {
        waiting = max(0, waiting - count)
        // Out of speech: gather a cushion again before the next words.
        if waiting == 0, isOn { player.pause() }
    }
}
