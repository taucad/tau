import Foundation
import RevZeroCore
#if os(iOS)
import UIKit
#endif

/// `check_model`: the assistant works out whether its own model holds up, and corrects it (D378 to D380).
///
/// It is the sister of `try_model`. The words that the two share are in `docs/decisions/trial-tool.md`. What it takes and what it
/// says are the core's (`core/src/study/tell.rs`), so a new kind of study needs nothing here.
extension AgentTool {
    static let checkSummary = "Work out how the open model does in use, with an analysis of its parts at rest: \(studyKindsReady().joined(separator: ", ")). Use it before you say that something bears a load, stays cool enough or does any other such work, and again after a change that was to mend it. When the person gave a number, such as 300 N, put it in as they said it, and set the limit in `expect` before you see the answer. Say how it is held as it will be in use: a face that is held turns nowhere, so do not hold more than the wall or the screws do. Each part says what it is made of in the model; correct that first when it is missing. For whether something stands, tips, slides or is pulled off, use try_model instead. It changes nothing in the model. The result says first whether the limits are kept, then every number with how far off it can be and where the worst spot is, and what was assumed, with a picture in colours. It is for a question that is new, or for trying a change. What the project keeps as its checks is asked again with run_checks, whether something fits or can be made is for check_claims, and what one number is for ask_model."

    /// Written once, since it is the same in every request.
    static let checkInput: JSONValue = (try? JSONDecoder().decode(JSONValue.self, from: Data(studyToolSchema().utf8))) ?? [:]
}

/// Answers one question after another on a thread of its own, so that it holds up nobody and two agents do not fill the memory.
actor AnalysisAsker {
    private let queue = DispatchSerialQueue(label: "com.taucad.revzero.check", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    /// It keeps what it worked out, so a check after a correction costs less. The person's own checks have another one,
    /// because a new question stops the one before.
    private let desk = StudyDesk(bytes: memoryPlan(available: UInt64(EngineHost.available)).engineCacheBytes / 2)

    func answer(_ input: String, about scene: ModelScene) async throws -> (told: StudyTold, outcome: CheckOutcome?, took: Duration) {
        try Task.checkCancellation()
        let began = ContinuousClock.now
        let (places, parts) = try StudyPlacedPart.looked(at: scene)
        let told = try await withTaskCancellationHandler { try desk.tell(input: input, parts: parts) } onCancel: { [desk] in desk.stop() }
        try Task.checkCancellation()
        // It is for a picture, and no report is written from it.
        return (told, told.outcome.map { CheckOutcome($0, name: told.name, of: scene, looked: places, answer: nil) }, began.duration(to: .now))
    }

    /// For a memory warning. What runs goes on.
    nonisolated func release() { desk.clear() }
}

extension AppModel {
    func checkModel(_ input: JSONValue, on page: ModelPage, work: inout TurnWork) async -> ToolResult {
        // It is told what is recorded, never what a hand still holds.
        let now = await page.read()
        guard !now.isEmpty else { return .failure("There is nothing to check yet. Make the model first.") }
        guard let still = await page.still(of: now) else { return .failure("The model could not be finished. Try again.") }
        guard still.building.isEmpty else { return .failure("It cannot be checked yet, because this is still being built: \(still.building.joined(separator: ", ")). What is built is kept, so do something else and check it again later.") }
        guard still.missing.isEmpty, let scene = still.scene else { return .failure("The model does not build, so it cannot be checked. \(still.missing.first ?? "")") }
        guard !work.isStopped else { return .failure(AgentTool.stopped) }
        let asker = analyses ?? AnalysisAsker()
        analyses = asker
        let asking = Task { try await asker.answer(input.text, about: scene) }
        // An agent that is put down is not always a task that is cancelled.
        let watching = Task { [isPutDown = work.isPutDown] in
            while !Task.isCancelled {
                if isPutDown() { return asking.cancel() }
                try? await Task.sleep(for: .milliseconds(200))
            }
        }
        defer { watching.cancel() }
        do {
            let (told, outcome, took) = try await withTaskCancellationHandler { try await asking.value } onCancel: { asking.cancel() }
            guard !work.isStopped else { return .failure(AgentTool.stopped) }
            var result = ToolResult(text: told.report)
            if let expecting = input["expecting"]?.string, !expecting.isEmpty { result.text += "\nYou expected: \(expecting)" }
            // The system takes the GPU away from an app that has left the screen.
            if let outcome, let field = told.shown, let renderer, !work.isBrief, !Host.isInBackground,
               let picture = try? await CheckPictures.along(outcome, first: Int(field), on: scene, renderer: renderer, see: work.see) {
                result.image = picture.data
                if let words = picture.words { result.text += "\nThe picture: \(words)" }
            }
            guard !work.isStopped else { return .failure(AgentTool.stopped) }
            if input["keep"]?.bool == true { result.text += "\n\(await keep(told, took, on: page, now, work: &work))" }
            return result
        } catch is CancellationError {
            return .failure(AgentTool.stopped)
        } catch {
            guard !work.isStopped else { return .failure(AgentTool.stopped) }
            return .failure("It could not be checked. \(message(for: error))")
        }
    }

    /// Puts the question into the project as one of its checks, with the answer that it has already (D671).
    private func keep(_ told: StudyTold, _ took: Duration, on page: ModelPage, _ now: ModelPage.Reading, work: inout TurnWork) async -> String {
        let change = SceneChange(files: [ProjectFile(path: told.path, bytes: Data(told.json.utf8))], start: nil, values: [], items: [])
        let answer = await page.write(change, at: now.version, by: work.author, while: { [work] in !work.isStopped })
        if case .outOfDate = answer { return "The question was not kept, because the model was changed at this moment." }
        guard answer.refusal == nil else { return "The question was not kept." }
        // It is no text of the model, so nobody has to read it again for it.
        let texts = work.texts
        work.landed(answer, change, on: now.version, of: page, undoneBy: await page.before([told.path], in: now))
        work.texts = texts
        await tests?.file(told, took: took, for: page.id)
        let stands = switch told.end {
        case .kept: "It passes for the model as it is."
        case .broken: "It does not pass yet, so the model is not complete until it does."
        case .unknown: "It is not clear whether it passes, so the model is not complete. Where nobody can say it, keep the question without the limit: then it has nothing to pass."
        case .noLimit: "It has no limit, so it is a question with an answer, and nothing that has to pass."
        }
        return "The question is kept as “\(told.name)”, as one of the project's checks. \(stands) The person finds it under “Checks” in the menu under the project's name."
    }
}
