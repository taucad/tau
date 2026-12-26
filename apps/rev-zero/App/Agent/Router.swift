import Decider
import Foundation
import os
import RevZeroCore
import UIKit

/// How much a request asks, decided on the device before anything is sent.
///
/// The words below were used to train the model in `Packages/Decider`. Changing them changes how well it answers;
/// measure with `docs/decider.md`.
enum Router {
    private nonisolated static let question = "How much work is this request for a 3D modelling assistant?"
    private nonisolated static let options = [
        Option("quick", "A small change, a question or a command. One value, colour, name or view."),
        Option("standard", "Making or reshaping one ordinary object."),
        Option("demanding", "A complicated design. Many parts that fit or move together, engineering precision, or a hard fault to find."),
    ]
    /// What a request may wait for the decision.
    private static let patience = Duration.milliseconds(600)
    /// Its name in the speed report.
    private static let model = "Decision model"
    private static let log = Logger(subsystem: "com.taucad.revzero", category: "router")

    /// While the person types, so that sending does not wait for it.
    static func prepare(measurements: Measurements) {
        guard UIApplication.shared.applicationState == .active else { return }
        LanguageHost.shared.prepareDecision { measurements.loaded(model, in: $0) }
    }

    /// `standard` when the device cannot say. A decision never stands in the way of a request.
    static func demand(of words: String, pictures: Int, in document: ModelDocument?, measurements: Measurements) async -> Demand {
        // iOS ends an app that uses the graphics processor from the background.
        guard UIApplication.shared.applicationState == .active else { return .standard }
        let clock = ContinuousClock()
        let start = clock.now
        do {
            let text = "\(place(document)) The person says: \(words)"
            guard let decision = try await answer(within: patience, { try await LanguageHost.shared.decide(question, about: text, among: options) }) else {
                log.notice("No decision in time")
                measurements.failed(model)
                return .standard
            }
            let time = clock.now - start
            measurements.answered(model, in: time)
            let parts = decision.likelihoods.map { UInt32($0 * 1_000) }
            guard let quick = parts.first, let demanding = parts.last else { return .standard }
            let answer = RevZeroCore.demand(quick: quick, demanding: demanding)
            log.info("\(parts, privacy: .public) in \(time, privacy: .public)")
            // A picture has to be understood, which the words do not show.
            return pictures > 0 && answer == .quick ? .standard : answer
        } catch DeciderError.away {
            // A language model has the memory, which is no failure.
            return .standard
        } catch {
            measurements.failed(model)
            log.notice("No decision: \(error, privacy: .public)")
            return .standard
        }
    }

    /// `nil` when it takes too long. The first one after an update waits while the system compiles for the graphics
    /// processor, which took seconds on a Mac. It goes on by itself, so the next one is quick. While a
    /// language model has the memory it fails at once.
    static func answer<Answer: Sendable>(within patience: Duration, _ decide: @escaping @Sendable () async throws -> Answer) async throws -> Answer? {
        let (answers, answer) = AsyncThrowingStream.makeStream(of: Answer?.self)
        Task {
            do { answer.yield(try await decide()) } catch { answer.finish(throwing: error) }
        }
        let deadline = Task {
            try await Task.sleep(for: patience)
            answer.yield(nil)
        }
        defer { deadline.cancel() }
        for try await first in answers { return first }
        throw CancellationError()
    }

    /// What is open, and the end of what the assistant said last: “yes” means nothing without it.
    private static func place(_ document: ModelDocument?) -> String {
        guard let document, !document.isEmpty else { return "No model is open." }
        let open = document.project.isAssembly
            ? "An assembly of \(document.scene?.build.instances.count ?? 1) parts is open."
            : "A single part is open, with \(document.parameters.count) parameters."
        guard let last = document.project.chat.last(where: { $0.role == .assistant })?.text.split(whereSeparator: \.isNewline).last
        else { return open }
        return "\(open) The assistant \(last.hasSuffix("?") ? "asked" : "said"): \(last.suffix(160))"
    }
}
