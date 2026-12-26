import Decider
import Foundation
import os
import RevZeroCore

/// Whether what was said during a conversation was meant for the app, or for somebody else in the room.
///
/// The words below were used to train the model in `Packages/Decider` (`training/meant.py`). Changing them changes how
/// well it answers; measure with `docs/decider.md`.
enum Heard {
    private nonisolated static let question = "Was this said to the assistant in the 3D modelling app?"
    private nonisolated static let options = [
        Option("yes", "Yes. It asks for something, answers the assistant, or is about the model."),
        Option("no", "No. It is said to someone else, or is about something else."),
    ]
    /// What a request may wait for the decision.
    private static let patience = Duration.milliseconds(600)
    /// Its name in the speed report.
    private static let model = "Spoken to the app"
    private static let log = Logger(subsystem: "com.taucad.revzero", category: "talk")

    #if DEBUG
    /// The next answer, for the simulator, which has no decision model.
    static var scripted: UInt32?
    #endif

    /// How likely it is, in thousandths, that the words were for somebody else. `nil` when the device cannot say.
    static func elsewhere(_ words: String, after last: String?, project: String?, measurements: Measurements) async -> UInt32? {
        #if DEBUG
        if let answer = scripted {
            scripted = nil
            return answer
        }
        #endif
        guard QuickChange.isPossible, !words.isEmpty else { return nil }
        let place = project.map { "“\($0)” is open." } ?? "No model is open."
        let said = last.map { " The assistant \($0.hasSuffix("?") ? "asked" : "said"): \($0.suffix(160))" } ?? ""
        let text = "\(place)\(said) Heard: \(words)"
        let clock = ContinuousClock()
        let start = clock.now
        do {
            guard let decision = try await Router.answer(within: patience, { try await LanguageHost.shared.decide(question, about: text, among: options) }),
                  let no = decision.likelihoods.last else {
                log.notice("No decision in time")
                measurements.failed(model)
                return nil
            }
            let time = clock.now - start
            measurements.answered(model, in: time)
            log.info("For somebody else: \(no, privacy: .public) in \(time, privacy: .public)")
            return UInt32(no * 1_000)
        } catch DeciderError.away {
            // A language model has the memory, which is no failure.
            return nil
        } catch {
            measurements.failed(model)
            log.notice("No decision: \(error, privacy: .public)")
            return nil
        }
    }
}
