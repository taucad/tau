import Decider
import Foundation
import os
import RevZeroCore
import UIKit

/// How a new model is best made, decided on the device while the kernel is on Auto (D175).
///
/// The words below were used to train the model in `Packages/Decider`, by `training/kernel_choice.py`. Change them
/// there too, and train again.
enum KernelChoice {
    private nonisolated static let question = "How is what the person asks for best made?"
    private nonisolated static let options = [
        Option("solids", "From simple solids: an ordinary object, a print, a toy, a mechanism, gears, threads, a pattern or letters."),
        Option("exact", "As an exact shape: for a STEP file, a machine shop or a mould, or with blended edges, an even hollow wall, a loft or a bent bar."),
        Option("other", "Not at all: it is a question, a command or talk, and no new object."),
    ]
    /// What a request may wait for the decision.
    private static let patience = Duration.milliseconds(600)
    /// Its name in the speed report.
    private static let model = "Kernel choice"
    private static let log = Logger(subsystem: "com.taucad.revzero", category: "kernel")

    /// `either` when the device cannot say. The assistant then chooses, as it does without this.
    static func making(of words: String, measurements: Measurements) async -> Making {
        #if DEBUG
        if let scripted = Demo.nextPick(among: options) { return RevZeroCore.making(solids: scripted == 0 ? 1_000 : 0, exact: scripted == 1 ? 1_000 : 0) }
        #endif
        // Who names a kernel has chosen, and the assistant reads the same words.
        guard !["openscad", "replicad", "solidgrad"].contains(where: words.lowercased().contains) else { return .either }
        // iOS ends an app that uses the graphics processor from the background.
        guard UIApplication.shared.applicationState == .active else { return .either }
        let clock = ContinuousClock()
        let start = clock.now
        do {
            guard let decision = try await Router.answer(within: patience, {
                try await Decider.shared.choose(question, about: "The person says: \(words)", among: options)
            }) else {
                log.notice("No decision in time")
                measurements.failed(model)
                return .either
            }
            let time = clock.now - start
            measurements.answered(model, in: time)
            let parts = decision.likelihoods.map { UInt32($0 * 1_000) }
            guard parts.count == options.count else { return .either }
            log.info("\(parts, privacy: .public) in \(time, privacy: .public)")
            return RevZeroCore.making(solids: parts[0], exact: parts[1])
        } catch {
            measurements.failed(model)
            log.notice("No decision: \(error, privacy: .public)")
            return .either
        }
    }
}

nonisolated extension Making {
    /// For the assistant, beside what the person sees.
    var brief: String? {
        switch self {
        case .either: nil
        case .solids: "Rev0 picked OpenSCAD for the new model they ask for: write it with write_model, and the parts of an assembly as .scad files."
        case .exact: "Rev0 picked exact shapes for the new model they ask for: write it with write_exact_model, and the parts of an assembly as .ts files."
        }
    }
}
