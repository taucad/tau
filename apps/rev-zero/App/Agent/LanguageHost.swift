import Decider
import DeviceModels
import Foundation
import Observation
import os
import RevZeroCore
import UIKit

/// Why a model on this device gave no answer, in the words the person reads.
nonisolated enum DeviceModelError: LocalizedError {
    case cannotAnswer(String), noRoom(String), tooLong(String), stopped(String)

    var errorDescription: String? {
        switch self {
        case .cannotAnswer(let words), .noRoom(let words), .tooLong(let words), .stopped(let words): words
        }
    }
}

/// What runs a language model. `LanguageRuntime` does, and `Stress` puts a script in its place.
nonisolated protocol LanguageRunning: Sendable {
    func load(from folder: URL, chat: ChatFormat, cache: Int) async throws
    /// Give the memory back.
    func release() async
    func count(_ text: String) async -> Int
    func answer(
        _ turns: [ChatTurn], schema: String?, limit: Int, temperature: Float, onText: @Sendable (String) -> Bool
    ) async throws -> LanguageRuntime.Answer
}

extension LanguageRuntime: LanguageRunning {
    func release() {
        // Without a graphics processor nothing was loaded, and MLX must not be touched.
        #if !targetEnvironment(simulator)
        unload()
        #endif
    }
}

/// The one owner of the memory that models on this device take: the decider's and a language model's.
///
/// `model_memory_step` in the core decides who may have it; this carries that out. The language model stays loaded for
/// two minutes after an answer, and leaves at once when the system runs short or the app leaves the screen.
@Observable
final class LanguageHost {
    /// There is one, because the process has one memory and MLX one cache.
    static let shared = LanguageHost()

    /// A language model is on its way into memory, which takes seconds.
    private(set) var isLoading = false

    private struct Resident {
        var entry: DeviceModelEntry
        var folder: URL
    }

    private static let patience = Duration.seconds(120)

    /// For the engine's caches, and to know whether the room is open.
    @ObservationIgnored weak var app: AppModel?
    @ObservationIgnored private let runtime: any LanguageRunning
    @ObservationIgnored private let measure: () -> Int
    /// The most the app could ever use, first read before the engine or any model has taken some.
    @ObservationIgnored private var ceiling: UInt64
    @ObservationIgnored private var memory = modelMemoryInitial()
    /// Rises when a language model lets go of the memory, so that what its loading reports afterwards is not heard.
    @ObservationIgnored private var hold = 0
    /// Rises with every answer asked for, so that the end of an older one is not taken for the end of this one.
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var resident: Resident?
    @ObservationIgnored private var loading: Task<Void, any Error>?
    @ObservationIgnored private var work: Task<Void, Never>?
    /// Ends the wait for the answer in hand.
    @ObservationIgnored private var end: AsyncThrowingStream<LanguageRuntime.Answer, any Error>.Continuation?
    @ObservationIgnored private var resting: Task<Void, Never>?
    /// The last model on its way out.
    @ObservationIgnored private var leaving: Task<Void, Never>?
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "language")

    init(runtime: any LanguageRunning = LanguageRuntime(), measure: @escaping () -> Int = { EngineHost.available }) {
        self.runtime = runtime
        self.measure = measure
        #if targetEnvironment(simulator)
        // It has no limit. This one lets every row be tried.
        ceiling = 8 << 30
        #else
        ceiling = UInt64(max(0, measure()))
        #endif
    }

    /// Whether the model could ever run on this device, so whether to offer it at all.
    func couldFit(_ entry: DeviceModelEntry) -> Bool { modelCouldFit(ceiling: ceiling, need: entry.needs.memory) }

    #if DEBUG
    var isEmpty: Bool { memory == modelMemoryInitial() }
    #endif

    // MARK: - Decisions

    /// A quick decision. It fails at once while a language model has the memory.
    func decide(_ question: String, about text: String, among options: [Option]) async throws -> Decision {
        guard step(.decisionAsked) == .decide else { throw DeciderError.away }
        return try await Decider.shared.choose(question, about: text, among: options)
    }

    /// Get ready for one, so that the first is quick too.
    /// - Parameter onLoad: Hears how long it took, when there was something to load.
    func prepareDecision(onLoad: @escaping (Duration) -> Void) {
        guard step(.decisionAsked) == .decide else { return }
        Task { if let time = await Decider.shared.prepare() { onLoad(time) } }
    }

    // MARK: - Answers

    /// One reply, after making room for the model and loading it where that is needed. Cancelling returns at once.
    /// - Parameter onText: Returns false to end the reply.
    func answer(
        _ turns: [ChatTurn], with entry: DeviceModelEntry, in folder: URL, schema: String?, limit: Int, temperature: Float,
        onText: @escaping @Sendable (String) -> Bool
    ) async throws -> LanguageRuntime.Answer {
        try Task.checkCancellation()
        // iOS ends an app that uses the graphics processor from the background.
        guard UIApplication.shared.applicationState != .background else { throw DeviceModelError.stopped(Self.left(entry.name)) }
        if let resident, resident.folder != folder { apply(.rested) }
        let effect = step(.languageAsked)
        guard effect == .free || effect == .answer else {
            throw DeviceModelError.stopped("This \(ThisDevice.name) is busy with another request. Try again in a moment.")
        }
        resting?.cancel()
        turn += 1
        let mine = turn
        if effect == .free { load(entry, from: folder) }
        let (answers, end) = AsyncThrowingStream.makeStream(of: LanguageRuntime.Answer.self)
        self.end = end
        work = Task { [runtime, loading, before = work] in
            do {
                // One that was stopped a moment ago may still be ending.
                await before?.value
                try await loading?.value
                try Task.checkCancellation()
                end.yield(try await runtime.answer(turns, schema: schema, limit: limit, temperature: temperature, onText: onText))
                end.finish()
            } catch {
                end.finish(throwing: self.plain(error, of: entry))
            }
        }
        defer { finish(mine) }
        for try await answer in answers {
            log.info("""
            \(entry.id, privacy: .public): \(answer.promptTokens) tokens read in \(answer.promptSeconds) s, \
            \(answer.replyTokens) written, \(answer.seconds) s in all, \(self.measure() >> 20) MB left
            """)
            app?.measurements.answered(entry.name, in: .seconds(answer.seconds), tokens: answer.replyTokens)
            return answer
        }
        throw CancellationError()
    }

    /// How long a text is for a model: exact while it is loaded, a guess on the safe side otherwise.
    func count(_ text: String, with id: String) async -> Int {
        guard resident?.entry.id == id else { return Int(estimatedTokens(bytes: UInt32(clamping: text.utf8.count))) }
        return await runtime.count(text)
    }

    /// Nobody waits for the answer any more: it is there, failed, or was stopped.
    private func finish(_ mine: Int) {
        guard mine == turn else { return }
        work?.cancel()
        _ = step(.answerEnded)
        guard memory.holder == .language else { return }
        resting = Task { [weak self] in
            try? await Task.sleep(for: Self.patience)
            guard !Task.isCancelled else { return }
            self?.apply(.rested)
        }
    }

    /// Make room, measure it and load the model. A load that nobody waits for any more still ends, and is used next time.
    private func load(_ entry: DeviceModelEntry, from folder: URL) {
        let mine = hold
        resident = Resident(entry: entry, folder: folder)
        isLoading = true
        // The one on its way out now. One that leaves later waits for this load.
        loading = Task { [before = leaving] in
            defer { if mine == hold { isLoading = false } }
            await before?.value
            await Decider.shared.makeWay()
            await app?.document?.engine.releaseMemory()
            guard mine == hold else { throw CancellationError() }
            let (free, need) = (UInt64(max(0, measure())), entry.needs.memory)
            log.info("\(entry.id, privacy: .public) needs \(need >> 20) MB of \(free >> 20) MB")
            guard step(.measured(fits: modelFits(available: free, need: need))) == .load else {
                throw DeviceModelError.noRoom(noRoom(for: entry.name))
            }
            let (clock, name) = (ContinuousClock(), entry.name)
            let start = clock.now
            do {
                try await runtime.load(from: folder, chat: entry.chat, cache: Int(modelCache(available: free - need)))
                app?.measurements.loaded(name, in: clock.now - start)
            } catch {
                guard mine == hold else { throw CancellationError() }
                _ = step(.loadFailed)
                app?.deviceModels.inspect(entry.id)
                throw error
            }
        }
    }

    // MARK: - What happens around it

    /// The system runs short of memory.
    func warn() {
        apply(.warning, because: { "This \(ThisDevice.name) ran short of memory, so \($0) stopped. Ask for a smaller step, or pick another model." })
    }

    /// The app is on the screen. One that the system started in the background could use less until now.
    func enterForeground() { ceiling = max(ceiling, UInt64(max(0, measure()))) }

    /// The app leaves the screen.
    func enterBackground() { apply(.background, because: Self.left) }

    /// The person picked a model that does not run here, so quick decisions may have the memory again.
    func rest() { apply(.rested) }

    /// Returns when a model that had to go is out of memory.
    func settled() async { await leaving?.value }

    /// A model's files are about to be deleted.
    func forget(_ id: String) {
        guard resident?.entry.id == id else { return }
        apply(.deleted, because: { "\($0) is not on this \(ThisDevice.name) any more. Download it again or pick another model." })
    }

    /// - Parameter because: Why an answer had to stop, from the model's name.
    private func apply(_ event: MemoryEvent, because reason: (String) -> String = { "\($0) stopped." }) {
        let (name, holder, end) = (resident?.entry.name ?? "The model", memory.holder, end)
        switch step(event) {
        case .stop: end?.finish(throwing: DeviceModelError.stopped(reason(name)))
        case .free: Task { await Decider.shared.makeWay() }
        // A language model leaves in `step`.
        case .unload where holder == .decider:
            leaving = Task { [before = leaving] in
                await before?.value
                await Decider.shared.release()
            }
        default: break
        }
    }

    private func step(_ event: MemoryEvent) -> MemoryEffect {
        let before = memory.holder
        let step = modelMemoryStep(state: memory, event: event)
        memory = step.state
        if before == .language, memory.holder != .language { leave() }
        return step.effect
    }

    /// Whatever ended its hold, the language model goes out the same way, and the next one waits for that.
    private func leave() {
        hold += 1
        isLoading = false
        resident = nil
        resting?.cancel()
        loading?.cancel()
        work?.cancel()
        leaving = Task { [runtime, loading, work, before = leaving] in
            await before?.value
            _ = await loading?.result
            // An answer keeps the model in memory until it ends.
            await work?.value
            await runtime.release()
            await Decider.shared.comeBack()
        }
        loading = nil
    }

    // MARK: - Words

    private static func left(_ name: String) -> String { "\(name) stops when you leave Rev0. Ask again." }

    private func noRoom(for name: String) -> String {
        app?.isInRoom == true
            ? "There is not enough memory for \(name) while the room view is open. Leave the room view and ask again."
            : "There is not enough memory free for \(name) right now. Close other apps and ask again, or pick another model."
    }

    private func plain(_ error: any Error, of entry: DeviceModelEntry) -> any Error {
        switch error {
        case is CancellationError, is DeviceModelError: return error
        case LanguageError.unavailable: return DeviceModelError.cannotAnswer(DeviceModels.simulatorWords(entry.name))
        case LanguageError.damaged: return DeviceModelError.cannotAnswer(DeviceModels.updateWords(entry.name))
        default:
            log.error("\(entry.id, privacy: .public) failed: \(error, privacy: .public)")
            app?.measurements.failed(entry.name)
            return DeviceModelError.stopped("\(entry.name) stopped part way. Ask again, or pick another model.")
        }
    }
}
