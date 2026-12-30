import Decider
import Foundation
import os
import RevZeroCore

/// Reads a request on the device and says which command it is, or which question about the open model, when the app can
/// answer it by itself.
///
/// The decision model picks from what the app can do and measure. The core writes the questions, finds the name in the
/// words and fills in the answer (`core/src/command.rs`).
enum QuickCommand {
    /// Its name in the speed report.
    private static let model = "Quick command"
    private static let log = Logger(subsystem: "com.taucad.revzero", category: "command")

    /// `nil` when the assistant should have the request.
    static func reading(of words: String, in app: AppModel, within patience: Duration) async -> SettledCommand? {
        guard QuickChange.isPossible, patience > .zero else { return nil }
        let place = app.commandPlace
        let context = app.document?.selectedTitle.map { "Selected: \($0)." } ?? ""
        guard let request = commandRequest(words: words, context: context, place: place) else { return nil }
        let clock = ContinuousClock()
        let start = clock.now
        do {
            guard let answer = try await Router.answer(within: patience, { try await answer(to: request, in: place) }) else {
                log.notice("No reading in time")
                app.measurements.failed(model)
                return nil
            }
            let time = clock.now - start
            app.measurements.answered(model, in: time)
            log.info("\(answer.likelihood)/\(answer.nameLikelihood) in \(time, privacy: .public)")
            guard let command = answer.command else { return nil }
            return commandSettle(
                words: words, place: place, command: command, likelihood: answer.likelihood,
                detail: answer.name, detailLikelihood: answer.nameLikelihood
            )
        } catch DeciderError.away {
            // A language model has the memory, which is no failure.
            return nil
        } catch {
            app.measurements.failed(model)
            log.notice("No reading: \(error, privacy: .public)")
            return nil
        }
    }

    private nonisolated struct Answer: Sendable {
        var command: Command?
        var likelihood: UInt32
        var name: UInt32?
        var nameLikelihood: UInt32 = 0
    }

    private nonisolated static func answer(to request: CommandRequest, in place: CommandPlace) async throws -> Answer {
        let options = request.options.enumerated().map { Option(String($0), $1.meaning) } + [Option("nothing", commandNothing())]
        let (at, likelihood) = try await QuickChange.pick(commandQuestion(), about: request.text, among: options)
        guard request.options.indices.contains(at) else { return Answer(command: nil, likelihood: likelihood) }
        var answer = Answer(command: request.options[at].command, likelihood: likelihood)
        if let detail = commandDetail(command: request.options[at].command, place: place) {
            let names = detail.options.enumerated().map { Option(String($0), $1) }
            let (name, likelihood) = try await QuickChange.pick(detail.question, about: request.text, among: names)
            (answer.name, answer.nameLikelihood) = (UInt32(name), likelihood)
        }
        return answer
    }
}

extension AppModel {
    /// The projects a request can name: not the open one.
    private var others: [Project] { projects.filter { $0.id != document?.id } }

    fileprivate var commandPlace: CommandPlace {
        let hasModel = document?.isEmpty == false
        return CommandPlace(
            hasModel: hasModel, canUndo: document?.canUndo ?? false, canRedo: document?.canRedo ?? false,
            parts: hasModel ? document?.partTitles ?? [] : [], projects: others.map(\.name), parameters: document?.parameters ?? []
        )
    }

    /// Do what was asked, through the same code as a tap. Returns what to say, or `nil` when it could not be done.
    /// `version` is the one that was shown when it was said.
    func obey(_ settled: SettledCommand, at version: String?) async -> String? {
        switch settled.command {
        case .parameters: return await go(to: .parameters) ? "Here are the parameters." : nil
        case .parts: return await go(to: .parts) ? "Here are the parts." : nil
        case .conversation: return await go(to: .conversation) ? "Here is the conversation." : nil
        case .room: return await go(to: .room) ? "Point the camera at the floor or a table." : nil
        case .projects: return await go(to: .projects) ? "Here are your projects." : nil
        case .settings: return await go(to: .settings) ? "The settings are open." : nil
        case .examples:
            (showsSettings, projectInSettings, reportsInSight) = (false, nil, nil)
            await showExamples(isAsked: true)
            return "Here are the examples."
        case .dark, .light, .system:
            appearance = settled.command == .dark ? .dark : settled.command == .light ? .light : .system
            return appearance == .system ? "The app is light or dark as your phone is." : "The app is \(appearance.rawValue) now."
        case .linesOn, .linesOff:
            showsLines = settled.command == .linesOn
            return "The lines are \(showsLines ? "on" : "off")."
        case .gridOn, .gridOff:
            showsGrid = settled.command == .gridOn
            return "The grid is \(showsGrid ? "on" : "off")."
        case .open:
            guard let place = settled.place.map(Int.init), others.indices.contains(place) else { return nil }
            let project = others[place]
            // One that is at work comes with its own assistant, and this one ends behind it.
            if session(of: project.id)?.document != nil {
                await visit(project)
                return document?.id == project.id ? "Opened \(project.name)." : nil
            }
            do { try await open(project, in: agent) } catch { return nil }
            return "Opened \(project.name)."
        default:
            guard let document, !document.isEmpty else { return nil }
            return await obey(settled, on: document, at: version)
        }
    }

    private func obey(_ settled: SettledCommand, on document: ModelDocument, at version: String?) async -> String? {
        switch settled.command {
        case .undo:
            // When something else has changed since it was said, the assistant sorts it out.
            guard document.canUndo, case .landed = await document.undo(at: version) else { return nil }
            return "Took back the last change."
        case .redo:
            guard document.canRedo, case .landed = await document.redo(at: version) else { return nil }
            return "Made the change again."
        case .rename:
            rename(document, to: settled.name ?? "")
            return "It is called \(document.project.name) now."
        case .value:
            return settled.name.flatMap { commandValue(name: $0, parameters: document.parameters, overrides: document.overrideList) }
        case .part:
            guard !isInRoom, let name = settled.name, document.lookAt(partTitled: name) else { return nil }
            panel = nil
            return "Here is the \(name.lowercased())."
        case .whole:
            guard !isInRoom else { return nil }
            panel = nil
            document.lookAtAll()
            return "Here is the whole model."
        default: return await measure(settled, of: document)
        }
    }

    /// Answer from the model itself, and only when it is the one on the screen.
    private func measure(_ settled: SettledCommand, of document: ModelDocument) async -> String? {
        await document.settled()
        let measured = document.revision
        guard let inspection = try? await document.engine.inspect(source: document.source, overrides: document.overrideList, expected: nil, joined: settled.command == .material),
              answerHolds(measured: measured, current: document.revision, isBuilding: document.isBuilding, hasFailed: document.failure != nil)
        else { return nil }
        return commandAnswer(command: settled.command, inspection: inspection, title: settled.name, titles: inspection.parts.map(document.title(of:)))
    }
}

private extension ModelDocument {
    /// What people read for each part on the screen, in the order the model draws them.
    var partTitles: [String] { (scene?.build.instances ?? []).compactMap(title(of:)) }

    /// `nil` for a part with no name of its own, such as a plain box.
    func title(of instance: Instance) -> String? {
        if let name = instance.name, instance.sourceStart == nil { return partPlace(name: name).title }
        guard let start = instance.sourceStart, let end = instance.sourceEnd else { return nil }
        let own = Set(outline.filter { $0.kind == .definition }.map(\.name))
        return outline.first { $0.kind == .operation && start <= $0.start && $0.end <= end && own.contains($0.name) }.map { nameWords(name: $0.name) }
    }

    /// The same for a measured part. Four parts called `leg` are measured as `leg 1` to `leg 4`.
    func title(of part: InspectedPart) -> String {
        let words = part.name.split(separator: " ")
        let name = words.count > 1 && words.last.flatMap { UInt($0) } != nil ? words.dropLast().joined(separator: " ") : part.name
        // Measured names leave out the assembly's own.
        return project.isAssembly ? partPlace(name: "/Assembly/\(name)").title ?? name : nameWords(name: name)
    }

    /// Select a part and bring it closer. Returns false when it is not there.
    func lookAt(partTitled title: String) -> Bool {
        guard let instance = scene?.build.instances.first(where: { self.title(of: $0) == title }) else { return false }
        showWhole()
        select(instance)
        look += 1
        return true
    }

    func lookAtAll() {
        showWhole()
        select(nil)
        look += 1
    }
}
