#if DEBUG
import Decider
import DeviceModels
import Foundation

/// The owner of model memory with a script in place of a model, because the simulator can run none.
extension Stress {
    /// Everything that can take the memory from a language model, again and again. Afterwards nobody may have it.
    static func models(in app: AppModel) async throws -> Bool {
        let script = ScriptedModel()
        let host = LanguageHost(runtime: script)
        var problems: [String] = []
        func expect(_ what: String, _ isSo: Bool) { if !isSo, !problems.contains(what) { problems.append(what) } }
        let steady = try await staysSteady("models") {
            expect("an answer arrives", await ask(host) == "Done")
            // The model rests in memory now, and a decision must not wait for it.
            expect("a decision is refused before it is asked", await isRefused(by: host))
            expect("the model stays for the next request", await ask(host) == "Done")
            host.warn()
            expect("a warning takes a resting model", host.isEmpty)

            var answer = Task { await ask(host, for: .seconds(5)) }
            try await Task.sleep(for: .milliseconds(20))
            host.warn()
            expect("one warning leaves an answer alone", !host.isEmpty)
            host.warn()
            expect("a second warning stops it", host.isEmpty)
            expect("the person is told", await answer.value.contains("ran short of memory"))

            answer = Task { await ask(host, for: .seconds(5)) }
            try await Task.sleep(for: .milliseconds(20))
            host.enterBackground()
            expect("the background holds nothing", host.isEmpty)
            expect("the person is told on leaving", await answer.value.contains("when you leave"))

            answer = Task { await ask(host, for: .seconds(5)) }
            try await Task.sleep(for: .milliseconds(20))
            answer.cancel()
            expect("stop works", await answer.value == "cancelled")
            expect("the next request is not harmed", await ask(host) == "Done")
            host.forget(entry.id)
            await host.settled()
            expect("a deleted model is gone", host.isEmpty)
        }
        let isBalanced = await script.isGone
        expect("every model that was loaded was released", isBalanced)
        for problem in problems { report("models: NOT SO: \(problem)") }
        return steady && problems.isEmpty
    }

    private static let entry = Demo.entry("script") { $0.needs.memory = 1 << 20 }

    /// What it said, or why it did not.
    private static func ask(_ host: LanguageHost, for time: Duration = .milliseconds(5)) async -> String {
        do {
            let turns = [ChatTurn(.user, "\(time / .milliseconds(1))")]
            return try await host.answer(
                turns, with: entry, in: entry.place.folder, schema: nil, limit: 10, temperature: 0, onText: { _ in true }
            ).text
        } catch is CancellationError {
            return "cancelled"
        } catch {
            return error.localizedDescription
        }
    }

    private static func isRefused(by host: LanguageHost) async -> Bool {
        do {
            _ = try await host.decide("", about: "", among: [Option("a", "A")])
        } catch DeciderError.away {
            return true
        } catch {}
        return false
    }
}

/// Takes as long to answer as the request says, in milliseconds.
private actor ScriptedModel: LanguageRunning {
    private(set) var isGone = true

    func load(from folder: URL, chat: ChatFormat, cache: Int) async throws { isGone = false }
    func release() { isGone = true }
    func count(_ text: String) -> Int { text.count }

    func answer(
        _ turns: [ChatTurn], schema: String?, limit: Int, temperature: Float, onText: @Sendable (String) -> Bool
    ) async throws -> LanguageRuntime.Answer {
        try await Task.sleep(for: .milliseconds(Double(turns.last?.text ?? "") ?? 0))
        _ = onText("Done")
        return LanguageRuntime.Answer(text: "Done", promptTokens: 1, replyTokens: 1, seconds: 0, promptSeconds: 0, finished: true)
    }
}
#endif
