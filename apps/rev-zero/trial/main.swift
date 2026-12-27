// Throwaway: what is written down when dictation ends the moment the speech does. Never merge.
import AVFoundation
import Speech

enum Way: String, CaseIterable { case before, after, pause }

func hear(_ file: URL, _ way: Way) async throws -> (atEnd: String, final: String, took: Duration) {
    print("speech \(SpeechTranscriber.isAvailable), dictation \(await DictationTranscriber.supportedLocales.count)")
    guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")) else { throw CocoaError(.featureUnsupported) }
    let module = DictationTranscriber(locale: locale, preset: .progressiveShortDictation)
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) { try await request.downloadAndInstall() }
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else { throw CocoaError(.featureUnsupported) }
    let audio = try AVAudioFile(forReading: file, commonFormat: format.commonFormat, interleaved: format.isInterleaved)
    precondition(audio.processingFormat.sampleRate == format.sampleRate, "\(audio.processingFormat) \(format)")
    let (input, feed) = AsyncStream.makeStream(of: AnalyzerInput.self)
    let analyzer = SpeechAnalyzer(modules: [module])
    try await analyzer.start(inputSequence: input)
    actor Text { var settled = "", now = ""; func take(_ w: String, _ f: Bool) { now = settled + w; if f { settled += w } } }
    let text = Text()
    let results = Task { for try await r in module.results { await text.take(String(r.text.characters), r.isFinal) } }
    let piece = AVAudioFrameCount(format.sampleRate * 0.085)
    let total = audio.length
    while audio.framePosition < total {
        guard let buffer = AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: piece) else { break }
        try audio.read(into: buffer, frameCount: piece)
        feed.yield(AnalyzerInput(buffer: buffer))
        try await Task.sleep(for: .milliseconds(85))
        // A check in the middle must not disturb what follows.
        if way == .pause, audio.framePosition > total / 2, audio.framePosition - AVAudioFramePosition(piece) <= total / 2 {
            try await analyzer.finalize(through: nil)
        }
    }
    let atEnd = await text.now
    let start = ContinuousClock.now
    if way == .before { await analyzer.cancelAndFinishNow() } else {
        feed.finish()
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        try await results.value
    }
    let final = way == .before ? atEnd : await text.now
    return (atEnd, final, ContinuousClock.now - start)
}

for path in CommandLine.arguments.dropFirst() {
    for way in Way.allCases {
        do {
            let r = try await hear(URL(fileURLWithPath: path), way)
            print("RESULT \(way.rawValue) | on screen at the end: “\(r.atEnd)” | sent: “\(r.final)” | \(r.took)")
        } catch { print("RESULT \(way.rawValue) failed: \(error)") }
    }
}
