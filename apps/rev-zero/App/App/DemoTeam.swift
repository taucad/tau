#if DEBUG
import Foundation

/// Several agents on one model, with their models' answers written down here, because nobody is signed in in the simulator.
enum DemoTeam {
    /// What each agent answers, in order. The coordinator has no title. The last words are said again when the app's own
    /// check asks once more.
    private static var script: [String: [Reply]] = [:]

    static func nextReply(for member: TeamMember) -> Reply? {
        guard let replies = script[member.title], let next = replies.first else { return nil }
        if replies.count > 1 { script[member.title]?.removeFirst() }
        return next
    }

    static func run(in app: AppModel) async throws {
        let before = app.topology
        defer { app.topology = before }
        app.topology = .threaded
        try await app.create(named: "Stand")
        app.document?.write(
            ["assembly.usda": Demo.stand, "plate.scad": Demo.plate, "post.scad": Demo.post], start: "assembly.usda"
        )
        await app.document?.settled()

        func start(_ role: AgentRole, _ title: String) -> ToolCall {
            ToolCall(id: "start_\(title)", name: "start_agent", input: ["role": .string(role.name), "title": .string(title), "task": "Change your part."])
        }
        func edit(_ file: String, _ old: String, _ new: String) -> Reply {
            Demo.call("edit_model", ["edits": [["file": .string(file), "find": .string(old), "replace": .string(new)]]])
        }
        let wait = ToolCall(id: "wait", name: "wait", input: [:])
        script = [
            "": [says(start(.builder, "Plate"), start(.builder, "Posts"), wait), says(wait), says("The stand has thicker feet and taller posts.")],
            "Plate": [edit("plate.scad", "60, 6]", "60, 8]"), says("The plate is 8 mm thick.")],
            "Posts": [edit("post.scad", "d = 12", "d = 14"), says("The posts are 14 mm across.")],
        ]
        try await play("Make it sturdier", in: app)
        let files = app.document?.files ?? [:]
        let isChanged = files["plate.scad"]?.contains("60, 8]") == true && files["post.scad"]?.contains("d = 14") == true
        let workers = app.agent.team?.members.filter { $0.role == .builder }.count ?? 0
        print("team: both parts changed: \(isChanged), workers left: \(workers), answer: \(last(in: app))") // lint: allow read by CI

        script = [
            "": [says(start(.thread, "Lid"), wait), says("The lid waits for your answer."), says("The lid is round, as you asked.")],
            "Lid": [says(ToolCall(id: "ask", name: "ask_person", input: ["question": "Round or square?"])), says("It is round now.")],
        ]
        try await play("Give it a lid", in: app)
        guard let team = app.agent.team, let lid = team.members.first(where: { $0.title == "Lid" }) else { return print("demo failed: no thread") } // lint: allow read by CI
        print("team: the thread asks: \(lid.chat.last?.text ?? "nothing"), answer: \(last(in: app))") // lint: allow read by CI
        team.say("Round", to: lid.id)
        for _ in 0..<200 where !team.isIdle || last(in: app) == "The lid waits for your answer." { try await Task.sleep(for: .milliseconds(50)) }
        print("team: after the answer: \(last(in: app))") // lint: allow read by CI
        print("demo ready: team") // lint: allow read by CI
    }

    private static func play(_ words: String, in app: AppModel) async throws {
        app.agent.send(words)
        while app.agent.isWorking { try await Task.sleep(for: .milliseconds(50)) }
        if let problem = app.agent.problem { print("team: problem: \(problem)") } // lint: allow read by CI
    }

    private static func last(in app: AppModel) -> String { app.document?.project.chat.last { $0.role == .assistant }?.text ?? "nothing" }

    private static func says(_ words: String) -> Reply {
        Reply(content: [["type": "text", "text": .string(words)]], text: words, stopReason: "end_turn")
    }

    private static func says(_ calls: ToolCall...) -> Reply {
        let content: [JSONValue] = calls.map { ["type": "tool_use", "id": .string($0.id), "name": .string($0.name), "input": $0.input ?? [:]] }
        return Reply(content: content, calls: calls, stopReason: "tool_use")
    }
}
#endif
