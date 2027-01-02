#if DEBUG
import Foundation
import RevZeroCore

/// Several agents on one model, with their models' answers written down here, because nobody is signed in in the simulator.
enum DemoTeam {
    /// What each agent answers, in order. The coordinator has no title. The last words are said again when the app's own
    /// check asks once more.
    private static var script: [String: [Reply]] = [:]

    /// The sessions whose models never answer, so that they can be photographed at work. The coordinator has no title.
    private static var held: Set<String> = []
    /// Whether one of them has asked and gets no answer.
    private static var isHolding = false

    /// Agents that answer nothing more while they have this many answers left.
    private static var gates: [String: Int] = [:]

    /// Whether the assistant was refused a tool that its role lacks, and measured the model itself.
    private static var wasRefused = false
    private static var hasMeasured = false
    /// What the thread was told last of its earlier turns.
    private static var recalled = ""

    static func nextReply(for member: TeamMember) async throws -> Reply? {
        let results = member.messages.last?["content"]?.array?.flatMap { $0["content"]?.array ?? [] } ?? []
        if member.id == 0, results.contains(where: { $0["text"]?.string == Denial.notPermitted.words }) { wasRefused = true }
        if member.id == 0, results.contains(where: { $0["text"]?.string?.contains(" mm") == true }) { hasMeasured = true }
        let told = member.messages.flatMap { $0["content"]?.array ?? [] }.compactMap { $0["text"]?.string }
        if member.title == "Lid", let words = told.last(where: { $0.hasPrefix("<your_earlier_work>") }) { recalled = words }
        // It is seen after its first step.
        if held.contains(member.title), member.title.isEmpty ? script[""]?.count == 1 : member.messages.count > 1 {
            isHolding = true
            defer { isHolding = false }
            while !unpaid.contains(member.title) { try await Task.sleep(for: .milliseconds(200)) }
        }
        asked.append(.init(by: member.title, model: member.pick.model))
        if out.contains(member.pick.model) || broken.contains(member.title) { throw GatewayError.status(503, nil, name: .modelOut, backIn: 3_600) }
        if unpaid.contains(member.title) { throw GatewayError.credit(needs: Demo.price) }
        while let gate = gates[member.title], script[member.title]?.count == gate { try await Task.sleep(for: .milliseconds(50)) }
        guard let replies = script[member.title], let next = replies.first else { return nil }
        if replies.count > 1 { script[member.title]?.removeFirst() }
        return next
    }

    /// The models that are out, and who asked which.
    private static var out: Set<String> = []
    private static var asked: [Asked] = []
    private struct Asked { let by, model: String }
    /// Those whose model is out, whichever it is.
    private static var broken: Set<String> = []

    /// Those whose next answer nobody can pay for.
    private static var unpaid: Set<String> = []

    static func run(in app: AppModel) async throws {
        try await app.create(named: "Stand")
        app.team = .flat
        // The plate grows downward, so a thicker one does not run into the posts, which its tests would refuse.
        let base = Demo.plate.replacing("-30, 0]) cube(", with: "-30, 6]) mirror([0, 0, 1]) cube(")
        app.document?.write(["assembly.usda": Demo.stand, "plate.scad": base, "post.scad": Demo.post], start: "assembly.usda")
        await app.document?.settled()

        func edit(_ file: String, _ old: String, _ new: String) -> Reply {
            Demo.call("edit_model", ["edits": [["file": .string(file), "find": .string(old), "replace": .string(new)]]])
        }
        script = [
            // It leads, so its own change is refused. It can measure.
            "": [edit("post.scad", "d = 12", "d = 20"), says(ToolCall(id: "measure", name: "measure_model", input: [:])), says(start(.worker, "Plate"), start(.worker, "Posts"), wait), says(wait), says("The stand has thicker feet and taller posts.")],
            "Plate": [edit("plate.scad", "60, 6]", "60, 8]"), says("The plate is 8 mm thick.")],
            "Posts": [edit("post.scad", "d = 12", "d = 14"), says("The posts are 14 mm across.")],
        ]
        try await play("Make it sturdier", in: app)
        let files = app.document?.files ?? [:]
        let isChanged = files["plate.scad"]?.contains("60, 8]") == true && files["post.scad"]?.contains("d = 14") == true
        let workers = app.agent.team?.members.filter { $0.role == .worker && $0.aside == nil }.count ?? 0
        let own = [AgentTopology.flat, .threaded].map { Set(AgentTool.offered(to: .coordinator, in: $0.rules)) }
        let changes = own.contains { $0.contains { toolNeeds(tool: $0.kind) == permissionBit(permission: .change) } }
        let reads = own.allSatisfy { $0.isSuperset(of: [.readModel, .measureModel, .lookAtModel]) } && hasMeasured
        let effort = app.agent.team?.members.first?.pick.effort.rawValue ?? "none"
        print("team: the assistant of a team can change the model: \(changes), was refused it: \(wasRefused), measures it: \(reads), effort: \(effort)") // lint: allow read by CI
        let offers = AgentTopology.allCases.flatMap { topology in
            AgentRole.allCases.map { role in (role, Set(TeamTool.definitions(of: role, in: topology.rules).compactMap { $0["name"]?.string })) }
        }
        let remember = offers.allSatisfy { $0.1.contains("read_memory") && $0.1.contains("write_memory") == ($0.0 != .helper) }
        let keepTasks = offers.allSatisfy { $0.0 == .coordinator || $0.1.contains("set_tasks") }
        print("team: every agent reads the memory and all but helpers write it: \(remember), every session has a task list: \(keepTasks)") // lint: allow read by CI
        print("team: both parts changed: \(isChanged), workers left: \(workers), answer: \(last(in: app))") // lint: allow read by CI

        guard let team = app.agent.team, let plate = team.members.first(where: { $0.title == "Plate" }) else { return print("demo failed: no worker") } // lint: allow read by CI
        func write(_ words: String, to session: TeamMember) -> ToolCall {
            ToolCall(id: "write_\(session.title)", name: "message_agent", input: ["agent": .number(Double(session.id)), "text": .string(words)])
        }
        // More work for a worker that has finished: it goes on.
        script = [
            "": [says(write("Make it 10 mm thick.", to: plate), wait), says("The plate is thicker.")],
            "Plate": [edit("plate.scad", "60, 8]", "60, 10]"), says("The plate is 10 mm thick.")],
        ]
        try await play("Make the plate thicker", in: app)
        try await become { team.isIdle && last(in: app) == "The plate is thicker." }

        // The same project goes on in threads.
        app.team = .threaded
        script = [
            "": [says(start(.thread, "Lid"), wait), says("The lid waits for your answer."), says("The lid is round, as you asked.")],
            "Lid": [says(ToolCall(id: "ask", name: "ask_person", input: ["question": "Round or square?", "choices": [["title": "Round"], ["title": "Square"]]])), says("It is round now.")],
        ]
        try await play("Give it a lid", in: app)
        guard let lid = team.members.first(where: { $0.title == "Lid" }) else { return print("demo failed: no thread") } // lint: allow read by CI
        print("team: the thread asks: \(lid.chat.last?.text ?? "nothing"), answer: \(last(in: app))") // lint: allow read by CI
        // As if the first answer was tapped.
        team.say(lid.chat.last?.choices?.first?.title ?? "", to: lid.id)
        for _ in 0..<200 where !team.isIdle || last(in: app) != "The lid is round, as you asked." { try await Task.sleep(for: .milliseconds(50)) }
        print("team: after the answer: \(last(in: app))") // lint: allow read by CI

        // More work for a thread that was resolved: it goes on.
        team.resolve(lid)
        script = [
            "": [says(write("Make it 4 mm thick.", to: lid), wait), says("The lid is thicker too.")],
            "Lid": [says("It is 4 mm thick.")],
        ]
        try await play("Make the lid thicker too", in: app)
        for _ in 0..<200 where !team.isIdle || last(in: app) != "The lid is thicker too." { try await Task.sleep(for: .milliseconds(50)) }
        let titles = team.members.filter { $0.id != 0 }.map(\.title).sorted().joined(separator: ", ")
        print("team: went on: \(titles), lid: \(lid.chat.last?.text ?? "nothing"), plate: \(plate.chat.last?.text ?? "nothing"), answer: \(last(in: app))") // lint: allow read by CI

        // The person stops the lid while it is at work. The assistant leaves it, until they speak again.
        let more = says(write("Go on.", to: lid))
        script = [
            "": [says(write("Make it 5 mm thick.", to: lid), wait), more, says("I left the lid as it is.")],
            "Lid": [says("It is 5 mm thick.")],
        ]
        held = ["Lid"]
        app.agent.send("Make the lid thicker still")
        for _ in 0..<200 where !team.isAtWork(lid.id) { try await Task.sleep(for: .milliseconds(50)) }
        team.stop(lid.id)
        held = []
        while app.agent.isWorking || team.isMoving { try await Task.sleep(for: .milliseconds(50)) }
        let isLeft = team.standing(of: lid) == .open(status: .idle) && lid.chat.last?.text != "It is 5 mm thick."
        script[""] = [says(write("Go on.", to: lid), wait), says("The lid is thicker.")]
        try await play("Go on with the lid", in: app)
        for _ in 0..<200 where !team.isIdle || last(in: app) != "The lid is thicker." { try await Task.sleep(for: .milliseconds(50)) }
        print("team: stopped by the person: left alone: \(isLeft), then: \(lid.chat.last?.text ?? "nothing"), lids: \(team.members.count { $0.title == "Lid" })") // lint: allow read by CI

        // The person writes in a session. The main conversation gets a copy and says nothing, until something has to move.
        var count = app.document?.project.chat.count ?? 0
        script = ["": [says("It belongs there.")], "Lid": [says("Yes, it is flat.")]]
        team.say("Is it flat?", to: lid.id)
        while team.isMoving || app.agent.isWorking { try await Task.sleep(for: .milliseconds(50)) }
        let isQuiet = app.document?.project.chat.count == count && lid.chat.last?.text == "Yes, it is flat."
        script = [
            "": [says(start(.thread, "Paint"), write("Paint has the color now.", to: lid)), says("The color has a session of its own."), says("The posts are red.")],
            "Lid": [says("I leave the color.")],
            "Paint": [says("Red it is.")],
        ]
        count = app.document?.project.chat.count ?? 0
        team.say("Make the posts red", to: lid.id)
        for _ in 0..<200 where !team.isIdle || app.agent.isWorking || last(in: app) != "The posts are red." { try await Task.sleep(for: .milliseconds(50)) }
        print("team: copies: quiet: \(isQuiet), moved: \((app.document?.project.chat ?? []).dropFirst(count).map(\.text).joined(separator: " / "))") // lint: allow read by CI

        // The person has something read in the middle of the coordinator's answer.
        let before = app.document?.project.chat.count ?? 0
        script = ["": [says("The lid is flat and blue.")]]
        Demo.half = ("I make the lid flat.", {
            app.agent.send("Blue, please")
            if let last = app.agent.waiting.last { app.agent.hurry(last.id) }
        })
        try await play("Make the lid flat", in: app)
        print("team: sent now: \((app.document?.project.chat ?? []).dropFirst(before).map { "\($0.role.rawValue): \($0.text)" }.joined(separator: " / "))") // lint: allow read by CI
        try await settleQuestions(with: lid, of: team, in: app)
        print("demo ready: team") // lint: allow read by CI
    }

    /// Two agents change the same line, each in its own idea, while the main model is on the screen and stays as it is.
    static func workInIdeas(in app: AppModel) async throws {
        try await app.create(named: "Stand")
        app.team = .threaded
        app.document?.write(Demo.plate)
        await app.document?.settled()
        guard let document = app.document else { return }
        let main = document.view
        func begin(_ idea: String, _ thread: String, _ words: String, _ height: String) async throws -> String {
            await document.show(main)
            await document.startIdea(named: idea, from: nil)
            let view = document.view
            let change: JSONValue = ["edits": [["file": .string(Project.defaultEntry), "find": "60, 6]", "replace": .string("60, \(height)]")]]]
            script[thread] = [says(ToolCall(id: "measure", name: "measure_model", input: [:])), Demo.call("edit_model", change), says("It is \(height) mm thick now.")]
            gates[thread] = 2
            script[""] = [says(start(.thread, thread), wait), says("“\(thread)” is at it."), says("It is done.")]
            app.agent.send(words)
            try await become { !app.agent.isWorking && script[thread]?.count == 2 }
            return view
        }
        let thick = try await begin("Thick", "Heavy foot", "Try a thicker plate", "10")
        let thin = try await begin("Thin", "Light foot", "Try a thinner plate too", "3")
        await document.show(main)
        func height(_ view: String) -> String { ["3", "6", "10"].first { document.openPage(in: view)?.now.source.contains("60, \($0)]") == true } ?? "none" }
        // They make their changes now, with neither idea on the screen, and are seen before their last words.
        gates = ["Heavy foot": 1, "Light foot": 1]
        try await become { height(thick) == "10" && height(thin) == "3" && script.values.filter { $0.count == 1 }.count >= 2 }
        await document.settled()
        let shown = ["3", "6", "10"].first { document.source.contains("60, \($0)]") } ?? "none"
        let workers = [thick, thin].map { app.agent.workers(in: $0).joined(separator: " and ") }.joined(separator: ", ")
        print("ideas: thick: \(height(thick)), thin: \(height(thin)), on the screen: \(document.idea ?? "Main") with \(shown), at work: \(workers), problem: \(app.agent.problem ?? "none")") // lint: allow read by CI
        // What was said in an idea shows that idea again, as it was before the work.
        if let asked = document.project.chat.first(where: { $0.text == "Try a thicker plate" }) { await document.look(like: asked) }
        await document.settled()
        print("ideas: at that message: \(document.idea ?? "Main") with \(document.source.contains("60, 6]") ? "6" : "another"), a look: \(document.isLook)") // lint: allow read by CI
        await document.look(at: nil)
        await document.show(main)
        _ = await app.go(to: .history)
        try await Task.sleep(for: .seconds(1))
        await Ruler.report()
        print("demo ready: ideas-at-work") // lint: allow read by CI
    }

    /// Two threads that each make their own version of one model at the same time, while the main one stays as it is. Then the
    /// assistant takes one of them, and its thread goes on in a new one.
    static func makeVariants(_ view: String, in app: AppModel) async throws {
        try await app.create(named: "Stand")
        app.team = .threaded
        app.document?.write(Demo.plate)
        await app.document?.settled()
        guard let document = app.document else { return }
        let names = ["Thick foot", "Thin foot"]
        func change(from old: String, to new: String) -> Reply {
            Demo.call("edit_model", ["edits": [["file": .string(Project.defaultEntry), "find": .string("60, \(old)]"), "replace": .string("60, \(new)]")]]])
        }
        script = [
            "": [says(start(.thread, names[0], isOwn: true), start(.thread, names[1], isOwn: true), wait), says("There are two now, a thick one that stays put and a thin one that prints fast.")],
            names[0]: [change(from: "6", to: "10"), says("It is 10 mm thick now.")], names[1]: [change(from: "6", to: "3"), says("It is 3 mm thick now.")],
        ]
        // They have made their change and not said so yet.
        gates = [names[0]: 1, names[1]: 1]
        func height(_ view: String?) -> String { ["3", "6", "8", "10"].first { document.openPage(in: view)?.now.source.contains("60, \($0)]") == true } ?? "none" }
        func session(_ name: String) -> TeamMember? { app.agent.team?.members.first { $0.title == name } }
        func ideas() async -> String {
            var said: [String] = []
            for idea in await document.past().views {
                _ = await document.page(in: idea.view)
                said.append("\(idea.name ?? "Main") \(idea.end == nil ? height(idea.view) : idea.end == .givenUp ? "put away" : "used")")
            }
            return said.sorted().joined(separator: ", ")
        }
        app.agent.send("Show me two ways to make the foot")
        // A new version starts as a copy, 6 mm thick, so it is there before its change is.
        try await become { names.map { height(session($0)?.variant?.view) } == ["10", "3"] }
        func atWork() -> [String] { names.filter { name in session(name)?.variant?.view.map { app.agent.workers(in: $0) == [name] } == true } }
        try await become { atWork() == names }
        print("variants: at once: \(await ideas()), at work: \(atWork().joined(separator: ", ")), problem: \(app.agent.problem ?? "none")") // lint: allow read by CI
        if view != "variants-at-work" {
            gates = [:]
            try await become { !app.agent.isWorking && app.agent.team?.isIdle == true }
        }
        if view == "variants-chosen" {
            let choice = ToolCall(id: "choose", name: "choose_variant", input: ["agent": .string(names[0])])
            script[""] = [says(choice), says("The thick one is your model now. The thin one is still there.")]
            try await play("Take the thick one", in: app)
            await document.settled()
            print("variants: chosen: \(await ideas()), answer: \(last(in: app))") // lint: allow read by CI
            script = ["": [says("It belongs there.")], names[0]: [change(from: "10", to: "8"), says("It is 8 mm thick in a variant of its own.")]]
            if let thick = session(names[0]) { app.agent.team?.say("Try 8 mm too", to: thick.id) }
            try await become { session(names[0])?.chat.last?.text == "It is 8 mm thick in a variant of its own." && app.agent.team?.isIdle == true }
            print("variants: went on: \(await ideas())") // lint: allow read by CI
            try await turnOffVariants(of: document, in: app)
            print("variants: while off: \(await ideas())") // lint: allow read by CI
        }
        _ = await app.go(to: .compare)
        try await Task.sleep(for: .seconds(3))
        await Ruler.report()
        print("demo ready: \(view)") // lint: allow read by CI
    }

    /// Whether variants are offered is the project's (D267), whatever the app's default is by then (D818), and nothing new is
    /// started while they are off.
    private static func turnOffVariants(of document: ModelDocument, in app: AppModel) async throws {
        let usual = app.usualVariants
        defer { app.usualVariants = usual }
        func offers() -> Bool {
            let tools = TeamTool.definitions(of: .coordinator, in: AgentTopology.threaded.rules, variants: app.makesVariants(in: document)) + [AgentTool.history.definition(variants: app.makesVariants(in: document))]
            let isOffered = ["own_variant", "start_idea"].map { word in tools.contains { $0.text.contains(word) } }
            return isOffered == [true, true]
        }
        func choose(_ choice: Bool?) async -> Bool {
            await app.note(document.id) { $0.variants = choice }
            return offers()
        }
        var said: [Bool] = []
        for choice in [Bool?.none, true, false] {
            for isOn in [true, false] {
                app.usualVariants = isOn
                said.append(await choose(choice))
            }
        }
        print("variants: offered in an older project, on, off: \(said.map { $0 ? "yes" : "no" }.joined(separator: " "))") // lint: allow read by CI
        script = ["": [says(start(.thread, "Round foot", isOwn: true)), says("Variants are off here.")]]
        try await play("Try a round foot as well", in: app)
        var work = TurnWork(base: 0)
        let result = await app.run(ToolCall(id: "off", name: AgentTool.history.rawValue, input: ["do": "start_idea", "name": "Oval foot"]), work: &work, in: app.agent)
        print("variants: off: threads \(app.agent.team?.members.count { $0.role == .thread } ?? 0), an idea was refused: \(result.failed)") // lint: allow read by CI
        _ = await choose(nil)
    }

    private static func ask(_ question: String, _ kind: QuestionKind, why: String? = nil, _ choices: [JSONValue] = []) -> ToolCall {
        var input: [String: JSONValue] = ["question": .string(question), "kind": .string("\(kind)")]
        if let why { input["why"] = .string(why) }
        if !choices.isEmpty { input["choices"] = .array(choices) }
        return ToolCall(id: "ask_\(question)", name: "ask_person", input: .object(input))
    }

    private static func answer(_ session: TeamMember, _ words: String, quote: String? = nil) -> ToolCall {
        var input: [String: JSONValue] = ["agent": .number(Double(session.id)), "answer": .string(words)]
        if let quote { input["quote"] = .string(quote) }
        return ToolCall(id: "answer_\(words)", name: "answer_question", input: .object(input))
    }

    private static func become(_ isTrue: () -> Bool) async throws {
        for _ in 0..<200 where !isTrue() { try await Task.sleep(for: .milliseconds(50)) }
    }

    /// Every way in which a question finds its answer (D231).
    private static func settleQuestions(with lid: TeamMember, of team: Team, in app: AppModel) async throws {
        func question(_ text: String) -> Question? { lid.chat.last { $0.text == text && $0.question != nil }?.question }
        func isShown(_ text: String) -> Bool { app.document?.project.chat.contains { $0.text == text && $0.asks != nil } == true }
        func begin(_ words: String) -> Reply { says(ToolCall(id: "begin_\(words)", name: "message_agent", input: ["agent": .number(Double(lid.id)), "text": .string(words)]), wait) }

        // The one that started it knows a fact, so the person never sees the question.
        let fact = "How thick is the wall?"
        script = ["": [begin("Fit the wall."), says(answer(lid, "3 mm")), says("The lid fits.")], "Lid": [says(ask(fact, .fact)), says("It fits a wall of 3 mm.")]]
        try await play("Fit the lid to the wall", in: app)
        try await become { team.isIdle && lid.chat.last?.text == "It fits a wall of 3 mm." }
        print("question: a fact: \(question(fact)?.answer ?? "open"), shown to the person: \(isShown(fact))") // lint: allow read by CI

        // It does not know, so the person gets it, and it does not stay with an agent that has finished.
        let size = "How wide is your phone?"
        script = ["": [begin("Make room for the phone."), says("I do not know.")], "Lid": [says(ask(size, .fact)), says("There is room for 75 mm.")]]
        try await play("Make room for my phone", in: app)
        try await become { team.standing(of: lid) == .open(status: .needsYou) }
        print("question: nobody knows: with the person: \(question(size)?.isWithPerson == true), shown to the person: \(isShown(size))") // lint: allow read by CI
        team.say("75 mm", to: lid.id)
        try await become { team.isIdle && !app.agent.isWorking && lid.chat.last?.text == "There is room for 75 mm." }

        // An agent cannot decide what the person wants, but it can pass on what they wrote.
        let shape = "Round corners, or sharp ones?"
        script = [
            "": [begin("Shape the corners."), says(answer(lid, "Round")), says("The lid asks you about its corners.")],
            "Lid": [says(ask(shape, .preference, [["title": "Round"], ["title": "Sharp"]])), says("The corners are sharp.")],
        ]
        try await play("Work on the corners of the lid", in: app)
        try await become { team.standing(of: lid) == .open(status: .needsYou) && !team.isMoving }
        let isLeft = question(shape)?.isWithPerson == true
        script[""] = [says(answer(lid, "Sharp", quote: "sharp corners")), says("The corners of the lid are sharp.")]
        try await play("I want sharp corners", in: app)
        try await become { team.isIdle && lid.chat.last?.text == "The corners are sharp." }
        print("question: what the person wants: left to them: \(isLeft), from their words: \(question(shape)?.answer ?? "open")") // lint: allow read by CI

        // The person decides otherwise later.
        guard let entry = lid.chat.last(where: { $0.text == shape && $0.question != nil }) else { return print("demo failed: no question") } // lint: allow read by CI
        script["Lid"] = [says("The corners are round now.")]
        team.answer(entry.id, of: lid, with: "Round")
        try await become { team.isIdle && lid.chat.last?.text == "The corners are round now." }
        print("question: decided otherwise: \(question(shape)?.answer ?? "open"), then: \(lid.chat.last?.text ?? "nothing")") // lint: allow read by CI

        // The assistant itself asks, and its turn ends with that.
        script = ["": [says(ask("One stand, or two?", .preference, [["title": "One"], ["title": "Two"]])), says("Two stands it is.")]]
        try await play("Make it ready to print", in: app)
        let own = app.document?.openQuestion
        if let own { app.agent.answer(own.id, with: "Two") }
        while app.agent.isWorking || team.isMoving { try await Task.sleep(for: .milliseconds(50)) }
        print("question: the assistant's own: \(own?.text ?? "nothing"), then: \(last(in: app)), left open: \(app.document?.openQuestion != nil)") // lint: allow read by CI

        try await workAlone(beside: lid, of: team, in: app)
        print("team: a thread recalls its file: \(recalled.contains("plate.scad (still as you left it)")), its measurement: \(recalled.contains("the model is the same now"))") // lint: allow read by CI
        rest(lid, of: team)

        // Also when it works alone. Whatever the person writes next is the answer.
        let stand = app.document?.project
        try await app.create(named: "Post")
        app.team = .solo
        app.document?.write(Demo.post)
        await app.document?.settled()
        let color = ToolCall(id: "color", name: "write_memory", input: ["title": "Color", "text": "Green like moss, as the person chose."])
        Demo.script = [says(ask("Which color?", .preference)), says(color), says("It is green now.")]
        try await play("Paint it", in: app)
        let alone = app.document?.openQuestion
        try await play("Something like moss", in: app)
        let settled = app.document?.project.chat.first { $0.id == alone?.id }?.question
        if let team = app.agent.team { await fill(team, in: app) }
        print("team: the assistant alone remembers: \(app.agent.team?.memory.last?.text ?? "nothing")") // lint: allow read by CI
        print("question: alone: \(alone?.text ?? "nothing"), answered: \(settled?.answer ?? "open"), then: \(last(in: app))") // lint: allow read by CI
        if let stand { try await app.open(stand, in: app.agent) }
    }

    /// A thread that nobody used for a week is resolved, but not before the person has seen what it said, and not again after
    /// they opened it again.
    private static func rest(_ lid: TeamMember, of team: Team) {
        let old = Date.now.addingTimeInterval(-8 * 24 * 60 * 60)
        (lid.changedAt, lid.seenAt) = (old, old)
        team.resolveUnused()
        let isUnseen = team.standing(of: lid) == .open(status: .idle)
        team.saw(lid)
        lid.seenAt = old
        team.resolveUnused()
        let isResolved = team.standing(of: lid) == .resolved
        team.reopen(lid)
        team.resolveUnused()
        print("team: after a week: unseen stays: \(isUnseen), seen is resolved: \(isResolved), reopened stays: \(team.standing(of: lid) == .open(status: .idle))") // lint: allow read by CI
    }

    /// Nothing written to the memory is refused or lost: not a long text, not one entry more than a request names, and not
    /// what the disk refuses.
    private static func fill(_ team: Team, in app: AppModel) async {
        guard let color = team.memory.first else { return }
        func write(_ title: String, _ text: JSONValue?) async -> ToolResult {
            await team.useMemory(.writeMemory, .object(["title": .string(title)].merging(text.map { ["text": $0] } ?? [:]) { $1 }))
        }
        func read(_ title: String) async -> String { await team.useMemory(.readMemory, ["title": .string(title)]).text }
        team.keep(color, true)
        let long = String(repeating: "Side wall 65 mm thick. ", count: 2_000) + "End"
        let isLongKept = await !write("Body shell", .string(long)).failed
        for number in 1...40 { _ = await write("Size \(number)", "3 mm") }
        let names = team.memoryTitles?["text"]?.string ?? ""
        let isLongRead = await read("Body shell").hasSuffix("End")
        let isOldRead = await read("Size 1").contains("Size 1 (from the assistant): 3 mm")
        let isUntouched = await write("Size 1", nil).failed && team.memory.contains { $0.title == "Size 1" }
        print("team: memory: long text kept: \(isLongKept), read: \(isLongRead), old one read: \(isOldRead), pinned named: \(names.contains(color.title)), not named: \(names.contains("and 10 older entries")), cut short takes nothing away: \(isUntouched), entries: \(team.memory.count)") // lint: allow read by CI

        // A folder that nothing can be written in stands for a full disk.
        let folder = app.store.folder(team.project).appending(path: ProjectStore.agents).path(percentEncoded: false), files = FileManager.default
        let onDisk = { (try? JSONDecoder().decode(TeamRecord.self, from: Data(contentsOf: URL(filePath: "\(folder)/team.json"))))?.notes?.contains { $0.title == "Full" } == true }
        func open(_ isOpen: Bool) {
            let paths = isOpen ? [folder, "\(folder)/team.json"] : ["\(folder)/team.json", folder]
            for path in paths { try? files.setAttributes([.posixPermissions: isOpen ? 0o700 : 0o500], ofItemAtPath: path) }
        }
        open(false)
        let answer = await write("Full", "Kept all the same.")
        let given = await app.store.team(of: team.project)?.notes?.last?.title
        let isHeld = !answer.failed && answer.text.contains("tries again") && !onDisk() && given == "Full"
        open(true)
        // Nobody asks for it: the store does it by itself.
        await app.store.written(.agents(team.project))
        print("team: full disk: held: \(isHeld), written later: \(onDisk())") // lint: allow read by CI
        app.problem = nil
        for entry in team.memory where entry.title != color.title { team.forget(entry) }
    }

    /// Solo in a project that has a thread: the assistant changes the model itself, takes that back, and has the thread go on.
    /// What the thread changed after it is not taken back with its own. The thread takes back its own when it is asked to later.
    private static func workAlone(beside lid: TeamMember, of team: Team, in app: AppModel) async throws {
        app.team = .solo
        func plate(_ old: String, _ new: String) -> Reply {
            Demo.call("edit_model", ["edits": [["file": "plate.scad", "find": .string(old), "replace": .string(new)]]])
        }
        let undo = ToolCall(id: "undo", name: "undo", input: [:])
        var results: [Bool] = []
        func thickness(_ height: String) { results.append(app.document?.files["plate.scad"]?.contains("60, \(height)]") == true) }
        script = [
            "": [plate("60, 10]", "60, 12]"), says(undo), says("The plate is 10 mm thick again.")],
            "Lid": [plate("60, 14]", "60, 16]"), says("The rim fits.")],
        ]
        try await play("Try a thicker plate", in: app)
        thickness("10")
        let write = ToolCall(id: "rim", name: "message_agent", input: ["agent": .number(Double(lid.id)), "text": "Make a rim that fits a plate of 14 mm."])
        script[""] = [plate("60, 10]", "60, 14]"), says(write, wait), says(undo), says("The lid has a rim.")]
        try await play("Give the lid a rim", in: app)
        try await become { team.isIdle && !app.agent.isWorking && last(in: app) == "The lid has a rim." }
        thickness("16")
        let fits = lid.chat.last?.text ?? "nothing"
        let back = ToolCall(id: "back", name: "message_agent", input: ["agent": .number(Double(lid.id)), "text": "Take the rim back."])
        script = ["": [says(back, wait), says("The rim is gone.")], "Lid": [says(undo), says("I took it back.")]]
        try await play("No rim after all", in: app)
        try await become { team.isIdle && !app.agent.isWorking && last(in: app) == "The rim is gone." }
        thickness("14")
        print("team: alone beside a thread: took back its own: \(results[0]), left what came after: \(results[1]), the thread: \(fits), took back its own later: \(results[2])") // lint: allow read by CI
    }

    /// Questions as the person sees them: open, answered, opened again, and settled by an agent.
    static func showQuestions(_ view: String, in app: AppModel) async throws {
        try await app.create(named: "Box")
        app.team = .threaded
        app.document?.write(Demo.plate)
        await app.document?.settled()
        let ways: [JSONValue] = [
            ["title": "Hinge at the back", "detail": "It stays with the box, but needs a pin and 6 mm more room."],
            ["title": "Lift off", "detail": "The simplest to print, and it can be put aside.", "advised": true],
            ["title": "Slide", "detail": "Nothing sticks out, but it opens only to one side."],
        ]
        let question = "Should the lid of the box lift off, slide, or turn on a hinge?"
        if view == "questions-own" {
            script = ["": [says(ask(question, .preference, why: "The walls get their final shape from it, so it is hard to change later.", ways))]]
            try await play("Give it a lid", in: app)
        } else {
            let isFact = view == "questions-agent"
            script = [
                "": [says(start(.thread, "Lid", "Work out the lid and how it opens."), wait), says("The lid has a question for you.")],
                "Lid": [says(isFact ? ask("How thick are the walls that the lid sits on?", .fact) : ask(question, .preference, ways)), says(isFact ? "The lid sits on walls of 3 mm." : "The lid lifts off, with a lip of 2 mm that keeps it in place.")],
            ]
            app.agent.send("Give it a lid")
            try await become { app.agent.team?.threads.first != nil }
            guard let team = app.agent.team, let lid = team.threads.first else { return print("demo failed: no thread") } // lint: allow read by CI
            if isFact { script[""] = [says(answer(lid, "3 mm, as in the project memory")), says("The lid fits the walls.")] }
            try await become { !app.agent.isWorking && !team.isMoving && (isFact || team.standing(of: lid) == .open(status: .needsYou)) }
            if ["questions-answered", "questions-opened"].contains(view), let entry = team.openQuestion(of: lid) {
                script[""] = [says("The box has a lid that lifts off.")]
                team.answer(entry.id, of: lid, with: "Lift off")
                try await become { team.isIdle && !app.agent.isWorking && last(in: app) == "The box has a lid that lifts off." }
            }
            if view == "questions-forwarded", let entry = team.openQuestion(of: lid) {
                // An agent answers with what the person wrote to it.
                script[""] = [says(answer(lid, "Lift off", quote: "simple to print")), says("The lid lifts off.")]
                try await play("Whatever is simple to print", in: app)
                try await become { team.isIdle && lid.chat.last { $0.id == entry.id }?.question?.isOpen == false && last(in: app) == "The lid lifts off." }
                app.open(lid)
            }
            if view == "questions-passed", let entry = team.openQuestion(of: lid) {
                // The person lets another thread decide.
                script["Wall"] = [says("The wall is 3 mm thick and flat.")]
                script[""] = [says(start(.thread, "Wall", "Look at the wall."), wait), says("The wall is flat.")]
                try await play("Look at the wall", in: app)
                guard let wall = team.threads.first(where: { $0.title == "Wall" }) else { return print("demo failed: no second thread") } // lint: allow read by CI
                script["Wall"] = [says(answer(lid, "Lift off")), says("The lid lifts off, because the wall has no room for a pin.")]
                team.pass(entry.id, of: lid, to: wall)
                try await become { team.isIdle && wall.chat.last?.text.hasPrefix("The lid lifts off") == true }
                app.open(wall)
            }
            if isFact { app.open(lid) }
        }
        app.panel = .conversation
        try await Task.sleep(for: .seconds(1))
        await Ruler.report()
        print("demo ready: \(view)") // lint: allow read by CI
    }

    /// The views of `showLines`: what the main conversation says of its threads, and every mark one can have.
    private static let lines: Set<String> = [
        "threads-started", "threads-silent", "threads-gathered", "threads-lost", "threads-steps", "threads-marks", "threads-search", "threads-failed", "threads-interrupted", "threads-tasks-left", "threads-news",
    ]

    /// Four threads are started, one and then three, get messages and answer, and one message goes to nobody.
    private static func showLines(_ view: String, in app: AppModel) async throws {
        try await app.create(named: "Land Rover")
        app.team = .threaded
        app.document?.write(Demo.plate)
        await app.document?.settled()
        func write(_ title: String, _ words: String) -> ToolCall {
            ToolCall(id: "write_\(title)_\(words)", name: "message_agent", input: ["agent": .string(title), "text": .string(words)])
        }
        let titles = ["Doors and bonnet that open on their hinges", "Suspension", "Engine bay", "Cabin controls"]
        let memory = ToolCall(id: "memory", name: "write_memory", input: ["title": "Who owns which file", "text": "Suspension has the chassis and the wheels. Engine bay has the engine. Nobody changes a shared size.", "keep": true])
        for title in titles { script[title] = [says("My part is in place.")] }
        let begins = titles.dropLast().map { start(.thread, $0) } + [wait]
        // One coordinator says what it did when the app asks for it, and the other never says anything.
        let isSilent = view == "threads-silent"
        // Three threads can work beside the coordinator at once, so the fourth comes before them.
        script[""] = [does([memory, start(.thread, titles[3]), wait], saying: ""), says(isSilent ? "" : "The cabin has a thread of its own now."), says(isSilent ? "" : "The controls are in the cabin.")]
        try await play("Put the controls in the cabin", in: app)
        script[""] = isSilent ? [does(begins, saying: ""), says("")] : [
            does(begins, saying: ""), says("The doors, the suspension and the engine bay each have a thread now. They keep to the sizes in the project memory."),
            says(wait), says(wait), says("All three parts are in place, and the doors open without touching the body."),
        ]
        try await play("Do it all, and make it move like the real one", in: app)
        guard let team = app.agent.team, team.threads.count == 4 else { return print("demo failed: no threads") } // lint: allow read by CI
        // Neither the start nor the end goes without words.
        try await become { !(app.document?.project.chat.last?.text ?? "").hasPrefix("The doors") && last(in: app) != "nothing" }
        let said = (app.document?.project.chat ?? []).filter { $0.role == .assistant }
        print("threads: answers: \(said.count), by the app: \(said.count { $0.author == ChatEntry.app }), blank: \(said.count { $0.text.isEmpty })") // lint: allow read by CI
        /// What passed since the person last wrote.
        func passed() -> [Passed] { (app.document?.project.chat ?? []).reversed().prefix { $0.role != .person }.flatMap { $0.work?.passed ?? [] } }
        if !["threads-started", "threads-silent"].contains(view) {
            script[""] = [
                says(write("Suspension", "Keep below 25 mm at full travel."), write("Suspension", "The front is at the left."), write("Engine bay", "The suspension stays below 25 mm."), wait),
                says(wait),
                says("Both know where they meet now."),
            ]
            try await play("The wheels touch the engine", in: app)
            let line = passed().count { $0.isSent && $0.kind == .words }
            print("threads: messages that went by title: \(line)") // lint: allow read by CI
            print("threads: their line: \(team.traffic(passed(), of: 0).beside.sign(in: team))") // lint: allow read by CI
        }
        if ["threads-lost", "threads-steps"].contains(view) {
            script[""] = [says(memory, write("Gearbox", "Go ahead: build the gearbox as you proposed, with five gears."), write("Cabin controls", "Leave room for the gear stick."), wait), says("The cabin leaves room for the gear stick.")]
            try await play("Go ahead with the gearbox", in: app)
            let steps = (app.document?.project.chat ?? []).compactMap(\.work).flatMap(\.steps)
            print("threads: lost: \(passed().count { $0.kind == .lost }), step: \(steps.first { $0.failed == true }?.title ?? "none")") // lint: allow read by CI
        }
        app.panel = .conversation
        try await Task.sleep(for: .seconds(1))
        func thread(_ place: Int) -> TeamMember? { team.members.first { $0.title == titles[place] } }
        // As they would stand after a day of work.
        if let failed = thread(1), let stopped = thread(2), ["threads-marks", "threads-search", "threads-failed", "threads-interrupted", "threads-tasks-left", "threads-news"].contains(view) {
            (broken, gates, script[""]) = ([failed.title], [stopped.title: 1], [says("")])
            _ = app.switchModel("claude-opus-5-6", .one, in: team.project, of: failed)
            team.say("Make it softer over bumps", to: failed.id)
            try await become { team.standing(of: failed) == .open(status: .failed) }
            team.say("Turn the engine around", to: stopped.id)
            try await become { team.isAtWork(stopped.id) }
            team.stop(stopped.id)
            (broken, gates) = ([], [:])
            try await become { team.isIdle && !app.agent.isWorking }
            print("threads: stands: \(team.standing(of: failed).name), \(team.standing(of: stopped).name)") // lint: allow read by CI
        }
        thread(3)?.tasks = [.init(title: "Shape the wheel", state: .done), .init(title: "Put the sticks on joints", state: .open)]
        for member in team.members where view != "threads-news" || member !== thread(0) { team.saw(member) }
        switch view {
        case "threads-marks", "threads-search", "threads-news": app.showSessions()
        case "threads-failed": thread(1).map(app.open)
        case "threads-interrupted": thread(2).map(app.open)
        case "threads-tasks-left": thread(3).map(app.open)
        case "threads-steps": app.drawer = app.document?.project.chat.last { $0.work?.steps.contains { $0.failed == true } == true }?.work.map(SessionDrawer.work)
        default: break
        }
        try await Task.sleep(for: .seconds(1))
        await Ruler.report()
        print("demo ready: \(view)") // lint: allow read by CI
    }

    /// Four threads, one for each place a thread can stand, and what the person sees of them.
    static func show(_ view: String, in app: AppModel) async throws {
        if lines.contains(view) { return try await showLines(view, in: app) }
        if view == "threads-states" { return try await showStates(in: app) }
        try await app.create(named: "Box")
        app.team = .threaded
        app.document?.write(Demo.plate)
        await app.document?.settled()
        func prepare(_ titles: String..., answer: String) {
            script[""] = [says(titles.map { start(.thread, $0, "Work out the \($0.lowercased()) of the box and say what you chose.") } + [wait]), says(answer)]
        }
        script = ["Feet": [says(view == "threads-table" ? table : "Four round feet, 12 mm across and 5 mm tall.")]]
        prepare("Feet", answer: "The box stands on four round feet.")
        try await play("Give it feet. They should be round and wide enough that the box stands still on a table that is not quite even, low enough that nothing rolls under it, and they must not scratch the wood. Four of them, one near each corner, and leave the middle of the floor free so that I can stick a label there. Use the same radius as the corners of the box if that works.", in: app)
        if let feet = app.agent.team?.threads.first { app.agent.team?.resolve(feet) }
        script["Base"] = [
            says(tasks(3, "Look at the base", "Make its floor 3 mm", "Write the thickness down")),
            says(ToolCall(id: "memory", name: "write_memory", input: ["title": "Wall and floor", "text": "3 mm everywhere, as the person asked."])),
            says("The base is 60 mm square with a floor of 3 mm."),
        ]
        prepare("Base", answer: "The floor of the base is 3 mm now.")
        try await play("Make the base thicker", in: app)
        script["Lid"] = [says([ToolCall(id: "ask", name: "ask_person", input: ["question": "Should the lid lift off, or turn on a hinge at the back?", "choices": [
            ["title": "Lift off", "detail": "Simple to print, and it can be put aside."], ["title": "Hinge at the back", "detail": "It stays with the box, but needs a pin and more room."],
        ]])])]
        func tasks(_ done: Int, _ titles: String...) -> ToolCall {
            ToolCall(id: "tasks", name: "set_tasks", input: ["tasks": .array(titles.enumerated().map { place, title in
                ["title": .string(title), "state": place < done ? "done" : place == done ? "doing" : "open"]
            })])
        }
        let look = ToolCall(id: "look", name: "look_at_model", input: ["from": "corner", "expecting": "The wall where the clasp goes, 3 mm thick."])
        script["Clasp"] = [
            says(tasks(0, "Look at the wall it goes on", "Shape the clasp", "Find a spring that fits", "Check that a thumb opens it")),
            says(tasks(2, "Look at the wall it goes on", "Shape the clasp", "Find a spring that fits", "Check that a thumb opens it"), start(.helper, "Wall", "How thick is the wall where the clasp goes, and is it flat there?"), start(.helper, "Spring", "Which spring fits behind the clasp? There are 12 mm of room, and a thumb has to bend it by 2 mm. Say how thick it is."), wait),
            says(wait),
        ]
        script["Wall"] = [says("The wall is 3 mm thick and flat.")]
        script["Spring"] = [says(tasks(1, "Measure the room there is", "Compare three thicknesses", "Say which one fits"), look), says("")]
        held = view == "threads-asked" ? ["Spring", ""] : ["Spring"]
        script[""] = [says([start(.thread, "Lid", "Work out the lid and how it opens.", forward: view == "threads-forwarded" ? 1 : 0), start(.thread, "Clasp", "Work out a clasp that a thumb can open.\n\nShared sizes:\n- The wall is 3 mm thick and 40 mm high.\n- The lid lies 2 mm over the edge.\n- Leave 0.3 mm between parts that move.\n\nMake it one piece with the wall, without a screw, and say how far the spring bends when it is opened.", forward: 1)]), says(["threads-status", "threads-previous"].contains(view) ? status : "[Lid](#3) and [Clasp](#4) each have a thread now.")]
        var pictures: [Attachment] = []
        // Five stand in rows of three, and two in one row.
        let count = ["threads-pictures": 5, "threads-forwarded": 2, "threads-previous": 2][view] ?? 0
        for data in await Demo.photos(of: app, count: count) { if let picture = await Attachment.make(from: data) { pictures.append(picture) } }
        app.agent.send("It needs a lid and a clasp", pictures: pictures)
        guard let team = app.agent.team else { return print("demo failed: no team") } // lint: allow read by CI
        for _ in 0..<100 where app.agent.reply.isEmpty && view != "threads-asked" || !team.threads.contains(where: { team.standing(of: $0) == .open(status: .needsYou) }) { try await Task.sleep(for: .milliseconds(50)) }
        print("threads: " + standings().map { state in // lint: allow read by CI
            "\(state.name): \(team.threads.filter { team.standing(of: $0) == state }.map(\.title).joined(separator: ", "))"
        }.joined(separator: "; ") + "; Memory: \(team.memory.map(\.title).joined(separator: ", "))")
        app.panel = .conversation
        try await Task.sleep(for: .seconds(1))
        func open(_ title: String) { if let session = team.members.first(where: { $0.title == title }) { app.open(session) } }
        // It is started by another session, which can take a while on a busy machine.
        for _ in 0..<200 where !team.members.contains(where: { $0.title == "Spring" }) { try await Task.sleep(for: .milliseconds(50)) }
        guard team.members.contains(where: { $0.title == "Spring" }) else { return print("demo failed: the spring was not started") } // lint: allow read by CI
        switch view {
        case "threads-on-hold":
            guard let id = app.document?.id, let clasp = team.members.first(where: { $0.title == "Clasp" }) else { break }
            // The wall is measured first, which can take a while on a busy machine.
            for _ in 0..<200 where team.status(of: clasp) != "Waiting for “Spring”" { try await Task.sleep(for: .milliseconds(50)) }
            await app.pause(id)
            let paused = team.status(of: clasp)
            await app.resume(id)
            let resumed = team.status(of: clasp)
            await app.pause(id)
            print("paused: \(paused), then \(resumed), then \(team.status(of: clasp))") // lint: allow read by CI
            open("Clasp")
        case "threads-left", "threads-left-chat", "threads-left-open":
            // As when the app was closed in the middle of it and is opened again.
            guard let document = app.agent.document else { break }
            app.panel = nil
            await app.agent.leave()
            await app.agent.meet(document)
            print("left: waits to go on: \(app.agent.waitsToGoOn)") // lint: allow read by CI
            // What a tap on the bar does.
            if view != "threads-left" { app.showReply() }
            if view == "threads-left-chat" { await DemoScroll.rest(in: app) }
            if view == "threads-left-open" { app.agent.team?.members.first { $0.title == "Clasp" }.map(app.open) }
        case "threads-no-credit", "threads-no-credit-open":
            Demo.balance = 0
            func runOut() async throws {
                // The spring's request is out, and may bring credit back. So the next one waits, and stops nobody.
                for _ in 0..<400 where !isHolding { try await Task.sleep(for: .milliseconds(50)) }
                unpaid = [""]
                app.agent.send("Make the lid lower")
                for _ in 0..<200 where app.credit.line.line.waiting == 0 { try await Task.sleep(for: .milliseconds(50)) }
                print("credit: \(app.credit.line.line.waiting) waits, at work: \(team.isMoving), \(app.agent.problem ?? "no problem")") // lint: allow read by CI
                unpaid = ["", "Spring"]
                while app.agent.isWorking { try await Task.sleep(for: .milliseconds(50)) }
            }
            try await runOut()
            print("credit: \(app.agent.problem ?? "no problem"), first \(app.agent.trouble.map { "\(remedy(trouble: $0))" } ?? "nothing")") // lint: allow read by CI
            // Put away over the model, it can still go on from the conversation.
            app.panel = nil
            app.agent.putAway()
            print("credit: put away, waits to go on: \(app.agent.waitsToGoOn)") // lint: allow read by CI
            unpaid = []
            app.agent.goOn()
            while app.agent.isWorking { try await Task.sleep(for: .milliseconds(50)) }
            print("credit: resumed, at work: \(team.isMoving), \(app.agent.problem ?? "no problem")") // lint: allow read by CI
            // The coordinator only waits now. Paused and resumed, it has nothing to say.
            if let id = app.document?.id {
                let count = team.conversation.count
                await app.pause(id)
                try await Task.sleep(for: .seconds(1))
                await app.resume(id)
                while app.agent.isWorking { try await Task.sleep(for: .milliseconds(50)) }
                print("credit: paused and resumed, new words: \(team.conversation.count - count)") // lint: allow read by CI
            }
            try await runOut()
            app.agent.putAway()
            app.showReply()
            if view == "threads-no-credit-open" { open("Clasp") }
        case "threads-list": app.showSessions()
        case "threads-held", "threads-held-main":
            app.showSessions()
            try await Task.sleep(for: .seconds(2))
            try await DemoHold.run(on: view == "threads-held" ? "Clasp" : "Box")
        case "threads-usage", "threads-usage-list":
            guard let id = app.document?.id else { break }
            await Demo.tellUse(of: id, in: app)
            app.projectInSettings = app.project(id)
        case "threads-open": open("Lid")
        // The conversation with all threads beside it, and then with one of them. The list has been put away, for this start only.
        case "threads-beside", "threads-beside-open":
            app.showsProjects = false
            UserDefaults.standard.removeObject(forKey: "projects")
            app.panel = .conversation
            app.showSessions()
            if view == "threads-beside-open", let lid = team.members.first(where: { $0.title == "Lid" }) {
                team.rename(lid, to: "Aerospike engine")
                open("Aerospike engine")
            }
        case "threads-long":
            if let lid = team.members.first(where: { $0.title == "Lid" }) { team.rename(lid, to: Demo.longName) }
            open(Demo.longName)
            try await DemoBar.reportAtRest(withRight: true)
        case "threads-working": open("Clasp")
        case "threads-looks":
            open("Clasp")
            app.session?.log = await Demo.looks(in: app, isOver: false)
        case "threads-nested": open("Spring")
        case "threads-hop":
            await DemoHop.run(in: app) { open("Spring") }
            // The same from the page of all of them.
            app.showSessions()
            await DemoHop.run(in: app) { open("Lid") }
            // And after a walk that comes by one of them twice.
            open("Clasp")
            open("Spring")
            app.showSessions()
            open("Clasp")
            await DemoHop.run(in: app) { open("Lid") }
        case "threads-messages", "threads-message":
            open("Clasp")
            try await Task.sleep(for: .seconds(1))
            let task = app.session.flatMap { session in session.chat.lazy.compactMap { team.passed($0, isTask: true) }.first }
            let words = "The wall is thick enough for a clasp of one piece. I need to know whether the lid has a lip at the front, because the hook has to hold on to something that does not bend. If there is none, I add one of 1.5 mm, 12 mm wide, in the middle, and keep the rest of the edge as it is."
            app.drawer = .messages([task, view == "threads-message" ? nil : Passed(kind: .words, isSent: true, other: 0, title: "", text: words)].compactMap(\.self))
        case "threads-draft":
            open("Lid")
            for data in await Demo.photos(of: app, count: 2) { if let picture = await Attachment.make(from: data) { app.session?.draft.pictures.append(picture) } }
            app.session?.draft.words = "On a hinge, like the one here"
        case "threads-model-new":
            Demo.prepared = .init(chooser: .model)
            try await Task.sleep(for: .seconds(2))
        case "threads-writing", "threads-model":
            open("Lid")
            try await Task.sleep(for: .seconds(1))
            Demo.prepared = .init(chooser: view == "threads-model" ? .model : nil)
            try await Task.sleep(for: .seconds(2))
        case "threads-pictures", "threads-forwarded":
            // They are files by now, or nobody would see them after the app was closed.
            guard let project = app.document?.id, pictures.count == count, pictures.allSatisfy({ (try? Data(contentsOf: app.store.sentPicture($0.id, of: project))) == $0.data }) else { return print("demo failed: the pictures were not kept") } // lint: allow read by CI
            if view == "threads-forwarded" { open("Lid") }
        case "threads-previous":
            // The one before the last: nearer to the end nothing is offered.
            app.messageToShow = app.document?.project.chat.filter { $0.role == .person && $0.author == nil }.dropLast().last?.id
        case "threads-behind": app.messageToShow = app.document?.project.chat.first?.id
        case "threads-tasks":
            open("Clasp")
            try await Task.sleep(for: .seconds(1))
            app.drawer = app.session.map(SessionDrawer.tasks)
        case "threads-work":
            app.drawer = team.members.first { $0.title == "Base" }?.chat.lazy.compactMap(\.work).first.map(SessionDrawer.work)
        case "threads-base": open("Base")
        case "threads-streaming", "threads-streaming-half":
            open("Base")
            try await Task.sleep(for: .seconds(1))
            guard let base = app.session else { break }
            script["Base"] = [says(DemoWords.answer(for: "formatting-lists"))]
            try await DemoStream.run(base, of: team, isHalf: view == "threads-streaming-half", in: app)
        case "threads-resolved", "threads-table": open("Feet")
        case "threads-several": app.drawer = (app.document?.project.chat.last?.work?.passed ?? app.agent.log?.passed).flatMap { app.agent.team?.once($0.filter { !$0.isSent || $0.kind == .task }) }.map(SessionDrawer.passed)
        default: break
        }
        try await Task.sleep(for: .seconds(1))
        await Ruler.report()
        print("demo ready: \(view)") // lint: allow read by CI
    }

    /// Its first column has names of sessions, which can be opened.
    private static let table = """
        The feet touch these parts:

        | Session | What it makes | Gap |
        |---|---|--:|
        | [Base](#2) | the floor that the feet stand under | 0 mm |
        | [The lid](#3) | nothing here | 40.5 mm |
        """

    /// How things stand, as the instructions ask for it. One name is too long for a line on a phone, and the last is of a session that does not exist.
    private static let status = """
        Two of four parts are done, and [the lid](#3) needs a word from you.

        **Done**
        - [Four round feet](#1): 12 mm across and 5 mm tall.
        - [Base](#2) is 60 mm square, with a floor of 3 mm.

        **Still working**
        - [The clasp that a thumb can open and close](#4) is shaped, and the spring behind it comes next. It has to fit [the lid](#3), so the two go on together.

        **Needs you**
        - [Lid](#3): should it lift off, or turn on a hinge at the back? A [handle](#99) can wait until then.
        """

    /// Each rule about how a thread stands, who may resolve it and whose model it asks, played once (D800 to D817). CI reads
    /// what came of it. The rules themselves are proved in the core: this shows that the app goes by them.
    private static func showStates(in app: AppModel) async throws {
        try await app.create(named: "Clock")
        app.team = .threaded
        app.document?.write(Demo.plate)
        await app.document?.settled()
        func tell(_ what: String, _ facts: String...) { print("states: \(what): \(facts.joined(separator: ", "))") } // lint: allow read by CI
        func tool(_ name: String, _ input: JSONValue) -> ToolCall { ToolCall(id: "\(name)_\(UUID().uuidString)", name: name, input: input) }
        func write(_ session: TeamMember, _ words: String) -> ToolCall { tool("message_agent", ["agent": .number(Double(session.id)), "text": .string(words)]) }
        func rests(_ team: Team) -> Bool { team.isIdle && !app.agent.isWorking }

        script = ["": [says(start(.thread, "Hands"), wait), says("The hands are on it.")], "Hands": [says("There are two hands.")]]
        try await play("Give it hands", in: app)
        guard let document = app.document, let team = app.agent.team, let hands = team.threads.first else { return print("demo failed: no thread") } // lint: allow read by CI
        func stands(_ session: TeamMember) -> String { team.standing(of: session).name }
        func resolve(_ session: TeamMember, _ more: [String: JSONValue] = [:]) -> ToolCall {
            tool("resolve_thread", .object(["agent": .number(Double(session.id))].merging(more) { $1 }))
        }

        // What the person has not seen is not put away for them, unless they say so. What they said counts once.
        script[""] = [says(resolve(hands)), says("It stays until you have seen it.")]
        try await play("What comes next?", in: app)
        let unseen = stands(hands)
        script[""] = [says(resolve(hands, ["quote": "Resolve the hands thread"])), says("It is resolved.")]
        try await play("Resolve the hands thread, please", in: app)
        let asked = stands(hands)
        script = ["": [says("")], "Hands": [says("They are longer.")]]
        team.say("Make them longer", to: hands.id)
        try await become { rests(team) && hands.chat.last?.text == "They are longer." }
        script[""] = [says(resolve(hands, ["quote": "Resolve the hands thread"])), says("You wrote there again, so it stays.")]
        try await play("And now?", in: app)
        tell("resolving", "unseen: \(unseen)", "asked for: \(asked)", "after new words: \(stands(hands))")

        // Two may have one name, and a number tells them apart. The one that is replaced leads to the other.
        script = ["": [says(start(.thread, "Hands"), wait), says("There is a second one.")], "Hands": [says("There are three hands.")]]
        try await play("Try three hands in a thread of its own", in: app)
        guard let other = team.threads.first(where: { $0 !== hands && $0.title == "Hands" }) else { return print("demo failed: no second thread") } // lint: allow read by CI
        tell("names", "\(team.threads.count) threads", "told apart: \(team.name(of: hands) != team.name(of: other))")
        script[""] = [says(resolve(hands, ["quote": "Go on with the three hands", "replaced_by": .number(Double(other.id))])), says("The three hands it is.")]
        try await play("Go on with the three hands", in: app)
        let (isLed, line) = (team.takenOver(hands) === other, team.status(of: hands).hasPrefix("Work goes on in"))
        team.reopen(hands)
        tell("replaced", "leads on: \(isLed)", "says so: \(line)", "opened again leads nowhere: \(team.takenOver(hands) == nil)", stands(hands))

        // Stopped by the person it rests, and the answer that was on its way changes nothing.
        (gates["Hands"], script) = (1, ["": [says("")], "Hands": [says("They are red.")]])
        team.say("Make them red", to: hands.id)
        try await become { team.isAtWork(hands.id) }
        let atWork = stands(hands)
        team.stop(hands.id)
        gates = [:]
        try await become { rests(team) }
        tell("interrupted", atWork, "then \(stands(hands))", team.status(of: hands), "late words: \(hands.chat.contains { $0.text == "They are red." })", "marked: \(hands.chat.contains { $0.interrupted == true })")

        // Stop in the main conversation leaves a thread alone, and what it reports waits for the person.
        (gates["Hands"], script) = (1, ["": [says(write(other, "Make them blue."), wait), says("They are blue.")], "Hands": [says("Blue.")]])
        app.agent.send("Make the three hands blue")
        try await become { team.isAtWork(other.id) && script["Hands"]?.count == 1 }
        app.agent.stop()
        try await become { !app.agent.isWorking }
        let goesOn = stands(other)
        gates = [:]
        try await become { rests(team) && team.updatesWait > 0 }
        let waits = team.updatesWait
        script[""] = [says("They are blue now.")]
        try await play("Well?", in: app)
        tell("stopped here", "the thread: \(goesOn)", "updates waiting: \(waits), then \(team.updatesWait)", last(in: app))

        // Whose model is asked, as the person changes their mind.
        let models = ["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5"]
        func now() -> String { [nil, hands, other].map { team.modelNow(of: $0).model }.map { $0.isEmpty ? "auto" : String($0.split(separator: "-")[1]) }.joined(separator: " ") }
        func pick(_ model: String?, _ scope: SwitchScope, _ thread: TeamMember? = nil) -> String {
            _ = app.switchModel(model, scope, in: document.id, of: thread)
            return now()
        }
        tell("models", "one: \(pick(models[0], .one, hands))", "only: \(pick(models[1], .all))", "one again: \(pick(models[2], .one, other))", "lifted: \(pick(nil, .all))", "project: \(pick(models[2], .project))", "new: \(pick(models[1], .started))")
        // The app's default is for new projects, and nobody here asks it.
        let (usual, before) = (app.models.choice(app.content.pack, in: nil), now())
        app.models.choose(models[0])
        tell("default", "changed nobody: \(before == now())", "a new one starts with \(app.models.name(of: team.pick(for: .thread).model))", "a new project with \(app.models.name(of: ProjectSeed.now.model))")
        app.models.choose(usual)

        // The model of one is out. It is asked once, nobody else stops, and another one takes the work up.
        _ = pick(models[1], .one, hands)
        (out, Self.asked) = ([models[1]], [])
        script = ["": [says("")], "Hands": [says("They are green.")]]
        team.say("Make them green", to: hands.id)
        try await become { stands(hands) == "failed" }
        let times = Self.asked.count { $0.by == hands.title && $0.model == models[1] }
        let card = Matter.thread(hands, of: team, in: app)
        let steps = [card?.remedy.first, card?.remedy.second].compactMap { $0.map { "\($0)" } }.joined(separator: " and ")
        let isQuiet = !hands.chat.contains { $0.role == .problem }
        _ = pick(models[2], .one, hands)
        team.say("Go on.", to: hands.id)
        try await become { rests(team) && hands.chat.last?.text == "They are green." }
        tell("model out", "asked \(times) time", "offers \(steps)", "not in the conversation: \(isQuiet)", "then \(stands(hands))", "by \(hands.chat.last?.author.map { String($0.split(separator: "-")[1]) } ?? "nobody")")
        out = []

        // The app is closed in the middle of it. One offer stands for all, and one tap lets them go on.
        (gates["Hands"], script) = (1, ["": [says("")], "Hands": [says("They tick.")]])
        team.say("Let them tick", to: hands.id)
        try await become { team.isAtWork(hands.id) }
        await app.agent.leave()
        gates = [:]
        await app.agent.meet(document)
        guard let team = app.agent.team, let hands = team.threads.first(where: { $0.number == hands.number }) else { return print("demo failed: the threads are gone") } // lint: allow read by CI
        let (offer, left) = (app.agent.problem ?? "no offer", team.status(of: hands))
        app.agent.goOn()
        try await become { rests(team) && hands.chat.last?.text == "They tick." }
        tell("closed", offer, left, "then \(hands.chat.last?.text ?? "nothing")")
        app.showSessions()
        try await Task.sleep(for: .seconds(1))
        await Ruler.report()
        print("demo ready: threads-states") // lint: allow read by CI
    }

    private static let wait = ToolCall(id: "wait", name: "wait", input: [:])

    private static func start(_ role: AgentRole, _ title: String, _ task: String = "Change your part.", forward: Int = 0, isOwn: Bool = false) -> ToolCall {
        ToolCall(id: "start_\(title)", name: "start_agent", input: ["role": .string(role.name), "title": .string(title), "task": .string(task), "forward": .number(Double(forward)), "own_variant": .bool(isOwn)])
    }

    private static func play(_ words: String, in app: AppModel) async throws {
        app.agent.send(words)
        while app.agent.isWorking || app.agent.team?.isMoving == true { try await Task.sleep(for: .milliseconds(50)) }
        if let problem = app.agent.problem { print("team: problem: \(problem)") } // lint: allow read by CI
    }

    /// The same with these answers, for a demo elsewhere.
    static func play(_ words: String, _ answers: [String: [Reply]], in app: AppModel) async throws {
        script = answers
        try await play(words, in: app)
    }

    private static func last(in app: AppModel) -> String { app.document?.project.chat.last { $0.role == .assistant }?.text ?? "nothing" }

    private static func says(_ words: String) -> Reply {
        Reply(content: [["type": "text", "text": .string(words)]], text: words, stopReason: "end_turn")
    }

    private static func says(_ calls: ToolCall...) -> Reply { says(calls) }

    /// Whoever gives work away and rests says so.
    private static func says(_ calls: [ToolCall]) -> Reply {
        does(calls, saying: calls.count > 1 && calls.contains { $0.name == wait.name } ? "The work is shared out." : "")
    }

    private static func does(_ calls: [ToolCall], saying words: String) -> Reply {
        let content: [JSONValue] = calls.map { ["type": "tool_use", "id": .string($0.id), "name": .string($0.name), "input": $0.input ?? [:]] }
        return Reply(content: (words.isEmpty ? [] : [["type": "text", "text": .string(words)]]) + content, text: words, calls: calls, stopReason: "tool_use")
    }
}

/// `--demo passing`: whole turns of a played assistant with a model that has tests. CI reads what came of them.
enum DemoPassing {
    /// A shelf whose tests go by how thick it is written. Below 3 mm it cannot be made, and below 8 mm it does not hold.
    private final class Bench: TestBench {
        private let record: TestRecord
        var isSilent = false
        var ran: [String] = []

        init() throws { record = try TestRecord(folder: URL.temporaryDirectory.appending(path: "passing-\(UUID().uuidString)").path(percentEncoded: false)) }

        private static func thickness(_ now: ModelPage.Reading) -> Int {
            now.files.values.joined().firstMatch(of: /thick = (\d+)/).flatMap { Int($0.1) } ?? 0
        }

        func checklist(of now: ModelPage.Reading, on page: ModelPage) async -> Checklist? {
            // A result is found by what its test read, so the question is a part of the name.
            func read(_ question: String) -> Data { Data("\(question) \(Self.thickness(now))".utf8) }
            let made = NeededTest(id: "made", title: "Thick enough to make", part: "Shelf", asks: .claim(file: "checks/shelf.json"), limits: [], asked: nil, now: read("made"), cost: .quick)
            let holds = NeededTest(id: "holds", title: "Holds a full row of books", part: "Shelf", asks: .claim(file: "checks/shelf.json"), limits: [], asked: nil, now: read("holds"), cost: .heavy)
            // Whoever writes this into the model takes a test away.
            return record.checklist(parts: ["Shelf"], tests: now.files.values.joined().contains("light use") ? [made] : [made, holds])
        }

        func run(_ tests: [NeededTest], of now: ModelPage.Reading, on page: ModelPage) async {
            let thick = Self.thickness(now)
            for test in tests where !isSilent {
                guard let read = test.now else { continue }
                ran.append("\(test.id) \(thick)")
                let least = test.cost == .quick ? 3 : 8
                let result = TestResult(met: thick >= least ? .yes : .no, words: "It is \(thick) mm thick, and \(least) mm are needed.", numbers: [], when: 0, tookMilliseconds: 0)
                try? record.keep(id: test.id, read: read, result: result)
            }
            // One that never answers goes on until it is stopped.
            while isSilent, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(50)) }
        }
    }

    private static func says(_ words: String) -> Reply {
        Reply(content: [["type": "text", "text": .string(words)]], text: words, stopReason: "end_turn")
    }

    private static func thick(_ old: Int, _ new: Int) -> Reply {
        Demo.call("edit_model", ["edits": [["find": .string("thick = \(old)"), "replace": .string("thick = \(new)")]]])
    }

    static func run(in app: AppModel) async throws {
        let bench = try Bench()
        app.tests = bench
        try await app.create(named: "Shelf")
        guard let document = app.document else { return }
        document.write("thick = 10;\ncube([200, 80, thick]);")
        await document.settled()
        _ = await app.go(to: .model)

        func play(_ what: String, _ script: [Reply]) async throws {
            bench.ran = []
            Demo.script = script
            app.agent.send("Make the shelf lighter")
            while app.agent.isWorking { try await Task.sleep(for: .milliseconds(50)) }
            print("passing: \(what): \(app.agent.problem ?? "ends well"), left \(Demo.script.count), ran \(bench.ran.joined(separator: ", "))") // lint: allow read by CI
            app.agent.dismiss()
        }
        // Too thin to make, then too thin to hold, then right. The heavy test runs when it is asked for, and once for each.
        try await play("corrected", [
            thick(10, 2), says("It is lighter."), thick(2, 5), says("It is lighter."), Demo.call("run_checks", [:]), thick(5, 8), Demo.call("run_checks", [:]),
            says("It is lighter and holds."),
        ])
        // It says that it is done, whatever it is told.
        try await play("stubborn", [thick(8, 2), says("It is lighter."), says("It is as light as it gets.")])
        // It goes on changing the model and never gets there. It is sent back three times.
        try await play("hopeless", [thick(2, 1), says("Done."), thick(1, 4), says("Done."), thick(4, 5), says("Done."), thick(5, 6), says("Done."), says("Never read")])
        // A turn that changes nothing is not held up by what is open.
        try await play("only asked", [says("It is 6 mm thick.")])
        // It takes a test away and stands by it. It is told once, and the person reads of it.
        try await play("eased", [
            Demo.call("edit_model", ["edits": [["find": "thick = 6", "replace": "thick = 10; // light use"]]]), says("Done."), says("It is for light use now."),
        ])
        document.write("thick = 6;\ncube([200, 80, thick]);")
        await document.settled()
        // What was found before is not worked out again, and tests that never answer hold nobody up.
        bench.isSilent = true
        try await play("silent", [thick(6, 7), says("Done."), says("It is not checked.")])
        bench.isSilent = false

        // A worker is sent back for what it made, and the one that leads it hears of what is still open.
        app.team = .flat
        let start = ToolCall(id: "start", name: "start_agent", input: ["role": "worker", "title": "Shelf", "task": "Make it lighter."])
        let wait = ToolCall(id: "wait", name: "wait", input: [:])
        let begins = Reply(
            content: [start, wait].map { ["type": "tool_use", "id": .string($0.id), "name": .string($0.name), "input": $0.input ?? [:]] },
            calls: [start, wait], stopReason: "tool_use"
        )
        bench.ran = []
        try await DemoTeam.play("Make it lighter still", [
            "": [begins, says("The shelf is lighter.")],
            "Shelf": [thick(7, 2), says("Lighter."), thick(2, 9), says("Lighter."), Demo.call("run_checks", [:]), says("It holds.")],
        ], in: app)
        print("passing: with a worker: \(app.agent.problem ?? "ends well"), ran \(bench.ran.joined(separator: ", "))") // lint: allow read by CI
        app.tests = nil
        print("demo ready: passing") // lint: allow read by CI
    }
}
#endif
