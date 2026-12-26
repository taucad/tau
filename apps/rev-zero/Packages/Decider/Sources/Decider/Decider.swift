import Foundation
import MLX

public enum DeciderError: Error {
    /// The simulator has no graphics processor MLX can use.
    case unavailable
    case damaged
    /// A larger model has the memory.
    case away
}

/// One possible answer, and what it means. The model reads the meaning, not the name.
public struct Option: Sendable {
    public var name: String
    public var meaning: String

    public init(_ name: String, _ meaning: String) {
        self.name = name
        self.meaning = meaning
    }
}

/// How likely each option is, in the order they were given. They add up to one.
public struct Decision: Sendable {
    public let options: [String]
    public let likelihoods: [Double]

    public var best: String { likelihoods.indices.max { likelihoods[$0] < likelihoods[$1] }.map { options[$0] } ?? "" }

    /// Where the answer lies on a scale whose steps were the options: 0 is the first of them.
    public var level: Double { zip(likelihoods.indices, likelihoods).reduce(0) { $0 + Double($1.0) * $1.1 } }
}

/// Makes small decisions on the device in a few milliseconds: which option fits, how much, or whether something is true.
///
/// It writes no text. It reads the question once with each option and says how likely each one is. The model is in
/// memory only while it is being used.
public actor Decider {
    public static let shared = Decider()

    /// How long the model stays in memory after a decision.
    private static let patience = Duration.seconds(30)
    /// What one text may take, in tokens. The end of a longer text is not read.
    private static let limit = 192
    /// What MLX may keep for reuse, in bytes. A decision needs about this much.
    private static let cache = 8 << 20

    private var encoder: Encoder?
    /// A larger model has the memory, and MLX's cache with it.
    private var isAway = false
    private var leaving: Task<Void, Never>?

    /// Which option fits. Give the options of a scale in order, and read `level`.
    ///
    /// - Parameter text: What the question is about.
    public func choose(_ question: String, about text: String, among options: [Option]) throws -> Decision {
        #if targetEnvironment(simulator)
        throw DeciderError.unavailable
        #else
        guard !isAway else { throw DeciderError.away }
        guard !options.isEmpty else { return Decision(options: [], likelihoods: []) }
        let scores = try withError {
            let encoder = try loaded()
            let start = [Tokenizer.start] + encoder.tokenizer.tokens("\(question) \(text)").prefix(Self.limit) + [Tokenizer.end]
            return try encoder.scores(options.map { start + encoder.tokenizer.tokens($0.meaning) + [Tokenizer.end] })
        }
        stayAwhile()
        // Softmax, from the largest down so that nothing overflows.
        let top = scores.max() ?? 0
        let weights = scores.map { exp(Double($0 - top)) }
        let total = weights.reduce(0, +)
        guard total.isFinite, total > 0 else { throw DeciderError.damaged }
        return Decision(options: options.map(\.name), likelihoods: weights.map { $0 / total })
        #endif
    }

    /// How likely a statement is true, going by a text.
    public func isTrue(_ statement: String, about text: String) throws -> Double {
        // The words it was trained with.
        let options = [
            Option("yes", "Yes, the text says so."), Option("unknown", "It cannot be known from the text."),
            Option("no", "No, the text says otherwise."),
        ]
        return try choose("Is this true?", about: "Text: \(text) Statement: \(statement)", among: options).likelihoods.first ?? 0
    }

    /// Read the model in and let the graphics processor get ready, so that the first decision is quick too.
    /// Returns how long that took, or `nil` when the model was there already or cannot be read.
    @discardableResult
    public func prepare() -> Duration? {
        guard encoder == nil else {
            stayAwhile()
            return nil
        }
        let start = ContinuousClock.now
        guard (try? choose("", about: "", among: [Option("ready", "Ready.")])) != nil else { return nil }
        return ContinuousClock.now - start
    }

    /// Give the memory back now.
    public func release() {
        leaving?.cancel()
        leaving = nil
        guard encoder != nil else { return }
        encoder = nil
        Memory.clearCache()
    }

    /// Give the memory to a larger model. Every question fails at once until `comeBack`, also one that was asked before
    /// and waited its turn. Asked again, it empties MLX's cache again.
    public func makeWay() {
        isAway = true
        release()
        #if !targetEnvironment(simulator)
        Memory.clearCache()
        #endif
    }

    /// The larger model is gone.
    public func comeBack() {
        isAway = false
        #if !targetEnvironment(simulator)
        Memory.cacheLimit = Self.cache
        #endif
    }

    private func loaded() throws -> Encoder {
        if let encoder { return encoder }
        Memory.cacheLimit = Self.cache
        guard let url = Bundle.module.url(forResource: "decider", withExtension: "safetensors") else { throw DeciderError.damaged }
        let fresh = try Encoder(contentsOf: url)
        encoder = fresh
        return fresh
    }

    private func stayAwhile() {
        leaving?.cancel()
        leaving = Task { [weak self] in
            try? await Task.sleep(for: Self.patience)
            guard !Task.isCancelled else { return }
            await self?.release()
        }
    }
}
