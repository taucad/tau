import Decider
import Foundation
import os
import RevZeroCore

/// Reads on the device whether a request is one thing the app can do or say by itself: undo, open a view, go dark, say
/// how tall the model is, point out a part. Nothing is sent, and it works signed out.
///
/// The decision model picks from what is possible at the moment, and the core decides whether it is sure enough
/// (`core/src/errand.rs`). `AppModel.run` then does it, through the same code as a tap or the assistant.
enum QuickErrand {
    private static let log = Logger(subsystem: "com.taucad.revzero", category: "errand")

    /// What to do, or `nil` when the assistant should have the request.
    static func reading(of words: String, in app: AppModel) async -> Errand? {
        let place = app.errandPlace
        guard QuickChange.isPossible, let question = errandQuestion(words: words, place: place) else { return nil }
        let clock = ContinuousClock()
        let start = clock.now
        do {
            let found = try await Router.answer(within: QuickChange.patience) { try await answer(to: question, words: words, place: place) }
            guard let found else {
                log.notice("No reading in time")
                return nil
            }
            log.info("\(found.errand == nil ? "none" : "one", privacy: .public), \(found.likelihoods, privacy: .public) in \(clock.now - start, privacy: .public)")
            return found.errand
        } catch {
            log.notice("No reading: \(error, privacy: .public)")
            return nil
        }
    }

    private nonisolated static func answer(
        to question: ErrandQuestion, words: String, place: ErrandPlace
    ) async throws -> (errand: Errand?, likelihoods: [UInt32]) {
        let (picked, likelihood) = try await pick(question)
        guard let detail = errandDetail(words: words, place: place, answer: UInt32(picked)) else {
            return (errandSettle(words: words, place: place, answer: UInt32(picked), likelihood: likelihood, detail: nil, detailLikelihood: 0), [likelihood])
        }
        let (item, sure) = try await pick(detail)
        let errand = errandSettle(
            words: words, place: place, answer: UInt32(picked), likelihood: likelihood, detail: UInt32(item), detailLikelihood: sure
        )
        return (errand, [likelihood, sure])
    }

    private nonisolated static func pick(_ question: ErrandQuestion) async throws -> (Int, UInt32) {
        let options = question.options.enumerated().map { Option(String($0), $1) }
        return try await QuickChange.pick(question.question, about: question.about, among: options)
    }
}

extension AppModel {
    /// What can be asked about now.
    var errandPlace: ErrandPlace {
        ErrandPlace(
            hasModel: document?.scene != nil && document?.isEmpty == false, isOpen: document != nil,
            parts: document?.namedParts.map(\.title) ?? [], projects: otherProjects.map(\.name), parameters: document?.parameters ?? []
        )
    }

    private var otherProjects: [Project] { projects.filter { $0.id != document?.id } }

    /// Do it, and say so in a sentence. `nil` when it cannot be done after all.
    func run(_ errand: Errand) async -> String? {
        func item<Item>(of items: [Item]) -> Item? {
            errand.item.flatMap { items.indices.contains(Int($0)) ? items[Int($0)] : nil }
        }
        switch errand.kind {
        case .undo:
            guard document?.canUndo == true else { return "There is nothing to take back." }
            document?.undo()
            return "Took back the last change."
        case .redo:
            guard document?.canRedo == true else { return "There is nothing to bring back." }
            document?.redo()
            return "Brought the change back."
        case .showModel: return await go(to: .model) ? "Here is the model." : nil
        case .showParameters: return await go(to: .parameters) ? "Here are the parameters." : nil
        case .showParts: return await go(to: .parts) ? "Here are the parts." : nil
        case .showConversation: return await go(to: .conversation) ? "This is the conversation so far." : nil
        case .showRoom: return await go(to: .room) ? "Here it is in your room." : nil
        case .showProjects: return await go(to: .projects) ? "Here are your projects." : nil
        case .showExamples, .showSettings:
            // Both open from the project list.
            _ = await go(to: .projects)
            if errand.kind == .showExamples { showsExamples = true } else { showsSettings = true }
            return "It is open."
        case .openProject:
            guard let project = item(of: otherProjects) else { return nil }
            do { try await open(project) } catch { return nil }
            return "Opened \(project.name)."
        case .lightAppearance:
            appearance = .light
            return "The app is light now."
        case .darkAppearance:
            appearance = .dark
            return "The app is dark now."
        case .systemAppearance:
            appearance = .system
            return "The app is now light or dark as your phone is."
        case .linesOn, .linesOff:
            showsLines = errand.kind == .linesOn
            return "The lines on the edges are \(showsLines ? "on" : "off")."
        case .gridOn, .gridOff:
            showsGrid = errand.kind == .gridOn
            return "The grid is \(showsGrid ? "on" : "off")."
        case .selectPart:
            guard let document, let part = item(of: document.namedParts) else { return nil }
            if panel != .parts { panel = nil }
            document.selection = part.statement
            document.part = part.name
            return "\(part.title) is selected."
        case .sayHeight, .sayWidth, .sayDepth, .saySize, .sayPieces, .sayVolume, .sayValue:
            guard let document else { return nil }
            return await document.fact(errand)
        }
    }
}

/// A part that has a name of its own, and how to select it.
struct NamedPart {
    var title: String
    var statement: Range<UInt32>?
    var name: String?
}

extension ModelDocument {
    /// The parts someone could name, once each. What the app calls “Box” or “Cut” is not a name.
    var namedParts: [NamedPart] {
        var parts: [NamedPart] = []
        if project.isAssembly {
            for case let name? in scene?.build.instances.map(\.name) ?? [] {
                if let title = Naming.part(name).title { parts.append(NamedPart(title: title, name: name)) }
            }
        } else {
            let own = Set(outline.filter { $0.kind == .definition }.map(\.name))
            // A definition says how a part is made. Where it is used is what stands in the model.
            var inside: UInt32?
            for node in outline {
                if let depth = inside, node.depth > depth { continue }
                inside = node.kind == .definition ? node.depth : nil
                guard node.kind == .operation, own.contains(node.name) else { continue }
                parts.append(NamedPart(title: Naming.operation(node).title, statement: node.start..<max(node.end, node.start)))
            }
        }
        var seen: Set<String> = []
        return parts.filter { seen.insert($0.title).inserted }
    }

    /// What was measured, in a sentence. The numbers are the built model's, never the decision model's.
    func fact(_ errand: Errand) async -> String? {
        await settled()
        guard failure == nil, let build = scene?.build, let bounds = build.bounds, bounds.min.count == 3, bounds.max.count == 3 else { return nil }
        func length(_ axis: Int) -> String { Literal.format(((bounds.max[axis] - bounds.min[axis]) * 10).rounded() / 10) + " mm" }
        switch errand.kind {
        case .sayWidth: return "It is \(length(0)) wide."
        case .sayDepth: return "It is \(length(1)) deep."
        case .sayHeight: return "It is \(length(2)) tall."
        case .saySize: return "It is \(length(0)) wide, \(length(1)) deep and \(length(2)) tall."
        case .sayPieces, .sayVolume:
            // Nothing is counted when the surface has a hole in it or is too detailed.
            guard let found = try? await engine.inspect(source: source, overrides: overrideList, expected: nil), found.bodies > 0 else { return nil }
            if errand.kind == .sayPieces { return found.bodies == 1 ? "It is one piece." : "It is \(found.bodies) separate pieces." }
            let (volume, weight) = (found.volume / 1_000, found.volume / 1_000 * Self.plasticDensity)
            return "It takes \(Literal.format((volume * 10).rounded() / 10)) cm³ of material. Printed solid in PLA, that is about \(Literal.format(max(1, weight.rounded()))) g."
        case .sayValue:
            guard let item = errand.item, parameters.indices.contains(Int(item)) else { return nil }
            let parameter = parameters[Int(item)]
            let (title, literal) = (parameterTitle(parameter: parameter), literal(of: parameter))
            let value = switch parameter.control {
            case .toggle: literal == "true" ? "on" : "off"
            case .choice(let options): options.first { $0.literal == literal }?.label ?? literal
            case .text: "“\(Literal.text(literal) ?? literal)”"
            case .vector: Literal.vector(literal).map { $0.map(Literal.format).joined(separator: " × ") } ?? literal
            case .number, .slider: literal
            }
            return "\(title.prefix(1).uppercased() + title.dropFirst()): \(value)."
        default: return nil
        }
    }

    /// Of PLA, the most common plastic for printing, in grams per cubic centimetre.
    private static let plasticDensity = 1.24
}
