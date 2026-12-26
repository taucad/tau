import Decider
import Foundation
import os
import RevZeroCore
import UIKit

/// Reads a request on the device and says which values it changes, when that is all it asks for. No language model, no
/// network and no account are needed, and it takes a fraction of a second.
///
/// The decision model says which parameter a few words mean and which way it goes. The core reads the numbers and
/// decides whether the result may be used (`core/src/adjust.rs`). Voice and other agents can ask the same question.
enum QuickChange {
    /// What a request may wait for the reading. After that the assistant gets it.
    private static let patience = Duration.milliseconds(1_500)
    /// Its name in the speed report.
    private static let model = "Quick change"
    private static let log = Logger(subsystem: "com.taucad.revzero", category: "quick")

    /// The values to set, or `nil` when the assistant should have the request.
    ///
    /// - Parameter last: What was changed just before in this way, so that “a bit more” means something.
    static func reading(of words: String, in document: ModelDocument, last: [Adjustment] = []) async -> [Adjustment]? {
        guard isPossible else { return nil }
        let (parameters, values) = (document.parameters, document.overrideList)
        var context: [String] = []
        if let title = document.selectedTitle { context.append("Selected: \(title).") }
        if let title = last.last?.title { context.append("Changed last: \(title).") }
        guard let request = adjustRequest(words: words, context: context.joined(separator: " "), parameters: parameters) else { return nil }
        let clock = ContinuousClock()
        let start = clock.now
        do {
            guard let answers = try await Router.answer(within: patience, { try await answers(to: request) }) else {
                log.notice("No reading in time")
                document.measurements.failed(model)
                return nil
            }
            let time = clock.now - start
            document.measurements.answered(model, in: time)
            let found = adjustSettle(request: request, answers: answers, parameters: parameters, overrides: values)
            let sure = answers.map { "\($0.likelihood)/\($0.wayLikelihood)" }.joined(separator: " ")
            log.info("\(found?.count ?? 0) values, \(sure, privacy: .public) in \(time, privacy: .public)")
            return found
        } catch DeciderError.away {
            // A language model has the memory, which is no failure.
            return nil
        } catch {
            document.measurements.failed(model)
            log.notice("No reading: \(error, privacy: .public)")
            return nil
        }
    }

    /// iOS ends an app that uses the graphics processor from the background.
    private static var isPossible: Bool { UIApplication.shared.applicationState == .active }

    private nonisolated static func answers(to request: AdjustRequest) async throws -> [AdjustAnswer] {
        let targets = request.targets.enumerated().map { Option(String($0), $1.meaning) } + [Option("nothing", adjustNothing())]
        var answers: [AdjustAnswer] = []
        for clause in request.clauses {
            let (place, likelihood) = try await pick(adjustQuestion(), about: clause.text, among: targets)
            var answer = AdjustAnswer(target: UInt32(place), likelihood: likelihood, way: 0, wayLikelihood: 0)
            // One part that is something else makes the whole request the assistant's.
            guard request.targets.indices.contains(place) else { return [] }
            let target = request.targets[place]
            if !target.ways.isEmpty {
                let ways = target.ways.enumerated().map { Option(String($0), $1) }
                let (way, likelihood) = try await pick(adjustWayQuestion(target: target), about: clause.text, among: ways)
                (answer.way, answer.wayLikelihood) = (UInt32(way), likelihood)
            }
            answers.append(answer)
        }
        return answers
    }

    /// The likeliest option, and how likely it is in thousandths.
    private nonisolated static func pick(_ question: String, about text: String, among options: [Option]) async throws -> (Int, UInt32) {
        #if DEBUG
        if let scripted = await Demo.nextPick(among: options) { return (scripted, 1_000) }
        #endif
        let decision = try await LanguageHost.shared.decide(question, about: text, among: options)
        guard let best = decision.likelihoods.indices.max(by: { decision.likelihoods[$0] < decision.likelihoods[$1] }) else {
            throw DeciderError.damaged
        }
        return (best, UInt32(decision.likelihoods[best] * 1_000))
    }
}

extension [Adjustment] {
    /// “Changed the wall thickness from 3 to 4 and the lid from on to off.”
    var sentence: String {
        "Changed " + map { "the \($0.title) from \($0.before) to \($0.after)" }.formatted(.list(type: .and).locale(Locale(identifier: "en"))) + "."
    }
}
