import Decider
import Foundation
import os
import RevZeroCore

/// Finds the example that already is what somebody asks for, while the assistant starts on its own.
///
/// The question and the way the options are written were used to train the decision model
/// (`Packages/Decider/training/examples.py`).
enum ExampleOffer {
    private nonisolated static let question = "Is one of these already what the person wants to make?"
    private nonisolated static let nothing = "None of these: something else has to be made."
    /// Nothing waits for it, and later than this it would come as a surprise.
    private static let patience = Duration.seconds(5)
    /// The decision model has not learned these yet, so it is not asked about them.
    private static let unlearned: Set = ["drawer-box", "soft-lid", "ball-head", "cup-lift", "scissor-lift", "screw-jack", "breakaway-clip", "chicken-coop"]
    /// Its name in the speed report.
    private static let model = "Example offer"
    private static let log = Logger(subsystem: "com.taucad.revzero", category: "example")

    static func example(for words: String, measurements: Measurements) async -> Example? {
        guard QuickChange.isPossible else { return nil }
        let examples = Example.all.filter { $0.folder != nil && $0.meaning != nil && !unlearned.contains($0.id) }
        let options = examples.map { Option($0.id, "\($0.name): \($0.meaning ?? "").") } + [Option("nothing", nothing)]
        let clock = ContinuousClock()
        let start = clock.now
        do {
            guard let (at, likelihood) = try await Router.answer(within: patience, {
                try await QuickChange.pick(question, about: "The person says: \(words)", among: options)
            }) else {
                measurements.failed(model)
                return nil
            }
            measurements.answered(model, in: clock.now - start)
            log.info("\(options[at].name, privacy: .public) \(likelihood)")
            return mayOffer(isExample: examples.indices.contains(at), likelihood: likelihood) ? examples[at] : nil
        } catch DeciderError.away {
            // A language model has the memory, which is no failure.
            return nil
        } catch {
            measurements.failed(model)
            log.notice("No answer: \(error, privacy: .public)")
            return nil
        }
    }
}
