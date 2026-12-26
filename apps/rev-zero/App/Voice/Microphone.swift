import AVFoundation

/// What the two ways of listening share.
nonisolated enum Microphone {
    /// Take the sound in `format`, with its loudness from 0 to 1, in pieces of about `frames`.
    ///
    /// `take` runs on the audio thread, so it may touch nothing but what it is given.
    static func tap(
        _ engine: AVAudioEngine, converting format: AVAudioFormat, every frames: AVAudioFrameCount,
        take: @escaping @Sendable (AVAudioPCMBuffer, Float) -> Void
    ) throws {
        let native = engine.inputNode.outputFormat(forBus: 0)
        guard native.sampleRate > 0, let converter = AVAudioConverter(from: native, to: format) else { throw DictationError.noMicrophone }
        converter.primeMethod = .none
        // Several microphones arrive side by side when echo is being removed, and the first is the clean one.
        if native.channelCount > 1, format.channelCount == 1 { converter.channelMap = [0] }
        engine.inputNode.installTap(onBus: 0, bufferSize: frames, format: native) { @Sendable buffer, _ in
            let capacity = AVAudioFrameCount((Double(buffer.frameLength) * format.sampleRate / native.sampleRate).rounded(.up)) + 16
            guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
            nonisolated(unsafe) var pending: AVAudioPCMBuffer? = buffer // lint: allow the block below runs before convert returns
            var failure: NSError?
            converter.convert(to: converted, error: &failure) { _, status in
                status.pointee = pending == nil ? .noDataNow : .haveData
                defer { pending = nil }
                return pending
            }
            if failure == nil, converted.frameLength > 0 { take(converted, loudness(of: buffer)) }
        }
    }

    static func loudness(of buffer: AVAudioPCMBuffer) -> Float {
        guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return 0 }
        var sum: Float = 0
        for index in 0..<Int(buffer.frameLength) { sum += samples[index] * samples[index] }
        let decibels = 10 * log10(max(sum / Float(buffer.frameLength), 1e-7))
        return min(max((decibels + 50) / 40, 0), 1)
    }
}
