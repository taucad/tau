import Foundation
import RevZeroCore
import UIKit

/// What a tool gives back to the model.
struct ToolResult {
    var text: String
    var image: Data?
    /// Where `image` was taken from.
    var sight: Vantage?
    /// What was measured for it, which its agent recalls in later turns.
    var measured: Measured?
    var failed = false
    /// What came of it, for the person, when that is more than the tool was asked for.
    var told: (title: String, words: String)?

    static func failure(_ text: String) -> ToolResult { ToolResult(text: text, failed: true) }

    func message(for call: ToolCall) -> JSONValue {
        var content: [JSONValue] = [["type": "text", "text": .string(text)]]
        if let image {
            content.append(["type": "image", "source": [
                "type": "base64", "media_type": "image/jpeg", "data": .string(image.base64EncodedString()),
            ]])
        }
        return ["type": "tool_result", "tool_use_id": .string(call.id), "content": .array(content), "is_error": .bool(failed)]
    }
}

/// Everything the assistant can do. Each tool does what a person could do on a screen, through the same code.
enum AgentTool: String, CaseIterable {
    case createProject = "create_project"
    case openProject = "open_project"
    case renameProject = "rename_project"
    case pinProject = "pin_project"
    case writeModel = "write_model"
    case writeExactModel = "write_exact_model"
    case writeAssembly = "write_assembly"
    case editModel = "edit_model"
    case placeBeside = "place_beside"
    case changeThing = "change_thing"
    case lookUpLibrary = "look_up_library"
    case setParameters = "set_parameters"
    case readModel = "read_model"
    case measureModel = "measure_model"
    case checkClaims = "check_claims"
    case lookAtModel = "look_at_model"
    case history
    case undo
    case show
    case setAppearance = "set_appearance"
    case setChoices = "set_choices"
    case setInstructions = "set_instructions"
    /// For models on the device only: see `definitions(for:document:)`.
    case writeFeatures = "write_features"

    /// Shown while it runs.
    var progress: String {
        switch self {
        case .createProject: "Starting a project"
        case .openProject: "Opening the project"
        case .renameProject: "Renaming"
        case .pinProject: "Arranging your projects"
        case .writeModel, .writeExactModel, .writeFeatures: "Building the model"
        case .writeAssembly: "Putting the parts together"
        case .placeBeside: "Putting it in its place"
        case .changeThing: "Changing something in the scene"
        case .editModel: "Changing the model"
        case .lookUpLibrary: "Looking up how to make it"
        case .setParameters: "Adjusting sizes"
        case .readModel: "Checking the model"
        case .measureModel: "Measuring the model"
        case .checkClaims: "Checking what it says about the model"
        case .lookAtModel: "Looking at the model"
        case .history: "Going through the history"
        case .undo: "Taking back a change"
        case .show: "Moving to another view"
        case .setAppearance: "Changing the appearance"
        case .setChoices: "Changing how it works"
        case .setInstructions: "Writing that down"
        }
    }

    var summary: String {
        switch self {
        case .createProject: "Create an empty project and open it. Something new needs one before it is made."
        case .openProject: "Open a project from the list on the person's screen."
        case .renameProject: "Rename the open project."
        case .pinProject: "Pin a project, which keeps it at the top of the project list, or unpin it."
        case .writeModel: "Write the open project's whole OpenSCAD model and build it. Use it for a new model or a redesign; use edit_model for anything smaller. The result reports measurements, problems and parameters, with a picture."
        case .writeExactModel: "Write the open project's whole model as exact shapes, in TypeScript with Replicad, and build it. It replaces whatever single model the project had. Use edit_model for anything smaller. The result is the same as for write_model."
        case .writeAssembly: "Write the open project as an OpenUSD assembly of several models, each in a file of its own, and build it. It turns a single model into an assembly, and later adds, replaces or removes whole files; anything not named stays as it is. Use edit_model for smaller changes. The result is the same as for write_model."
        case .editModel: "Change part of the open model by exact text replacement, then build it. Every `find` must occur exactly once in the current text of its file. Edits apply in order and all together, or not at all. The result is the same as for write_model."
        case .placeBeside: "Put another thing beside the open model, or beside anything else in the scene: a candlestick next to the dollhouse. The app builds it, measures both and works out a free place, so you need no coordinates, and the first model's files stay as they are. Give `file` and `text` for a new thing, written around its own origin; give `real_thing` instead for one the app has at its real size and weight, such as a phone to try in its case or on its stand; leave all three out to move a thing that is there. Use write_assembly instead for the parts of one object. The result says where it stands, with a picture."
        case .changeThing: "Give a whole thing in the scene one colour or finish, another name, or take it away: the candlestick in brass. Its file is not changed. To colour only a part of a thing, change its text with edit_model."
        case .lookUpLibrary: "Read how to use a module or function of the BOSL2 library, or find the ones that fit a word or two, such as “gear” or “threaded rod”. It works at once and changes nothing."
        case .setParameters: "Set values of the open model's existing parameters, exactly as if the person had moved the sliders. Prefer it whenever a parameter already covers the request."
        case .readModel: "Read the open model's current text, parameter values and build result, or one file of an assembly."
        case .measureModel: "Measure the open model as it is now: its size, how many separate objects it is, whether it stands, what it and each part weigh where they say what they are made of, and every fault the app finds. Name a part for the size and place of that part too. It is exact where a picture is not, and changes nothing."
        case .checkClaims: "Prove what you are about to say about the open model, or find where it is false: that a bolt, a shaft or a phone fits, that nothing stands in the way of a movement, that a wall round a hole is solid, that a hinge, a lid or a wheel has its play and is not joined to what holds it, that everything stays within a printer's size, that a door or a drawer never collides on its whole way, that parts can be put together, that a tool gets to where it has to cut, that no wall is too thin, that it prints without support. Use it before you tell the person that something fits or holds; a picture or a measurement cannot show it. Each claim is about the material in one simple region, about the gap between two parts as they stand, about a motion, or about how it is made. The answer is proved, not true with a place where it is false, or not decided, which is no pass. It changes nothing. A round hole made of flat pieces is a little narrower than its size, so claim a part with the play it needs, such as 19.8 for a shaft in a bore of 20."
        case .lookAtModel: "See the open model from another side, close up on one part, or cut open. Use it for what the picture you already have cannot show: a hidden side, a small feature, a wall or hollow inside."
        case .history: "The steps of the open model and its ideas. An idea is a copy under a name of its own, in which you change what you like while the model it was started from stays as it is. Start one for each when the person wants several versions to compare or wants to try something, and otherwise change the model itself. What you do next lands in the idea you are in, which is also what the person sees, so say in your answer which one that is. Use an idea or put one away only when the person chose. `list` says what there is and changes nothing. To take back the last change, list the steps and go back to the one before it."
        case .undo: "Take back the last change to the model that you made yourself. It is refused when somebody has changed the same since."
        case .show: "Take the person to a view: the model, its parameters, its parts, the conversation, the room (augmented reality), the list of their projects, the app's settings or the settings of the open project."
        case .setAppearance: "Make the app light, dark, or follow the phone."
        case .setChoices: "Change how the app works, only when the person asks for it: the kernel new models are made with, what models are designed for (in the open project, or in every new one when none is open), the model that answers from their next request on and how hard it thinks (in the open project, or in every project when none is open), and whether the viewer draws lines on the model's edges and a grid under it."
        case .setInstructions: "Write down what the person wants you to keep in mind from now on, only when they ask you to remember something or to always do it. It replaces the instructions for that place, which you have been given if there are any, so repeat what should stay. An empty text clears them."
        case .writeFeatures: "Make or remake the whole model from a list of solids and cuts, and build it. The result reports its size and problems."
        }
    }

    var input: JSONValue {
        func object(_ properties: JSONValue, required: JSONValue) -> JSONValue {
            ["type": "object", "properties": properties, "required": required, "additionalProperties": false]
        }
        // Said before the result is seen, so the result is compared with an intention and not explained away.
        let expect = object([
            "size": ["type": "array", "items": ["type": "number"], "description": "Size of the whole model along X, Y and Z in millimetres, with the values now in force."],
            "bodies": ["type": "integer", "description": "How many separate objects it is: what would come apart if picked up. A mug is 1, a box with its lid is 2."],
            "look": ["type": "string", "description": "What a picture of a correct result must show, in one sentence, including where the main features are."],
        ], required: ["size", "bodies", "look"])
        switch self {
        case .createProject, .renameProject:
            return object(["name": ["type": "string", "description": "A short name in sentence case."]], required: ["name"])
        case .openProject:
            return object(["id": ["type": "string", "description": "The id shown beside the project."]], required: ["id"])
        case .pinProject:
            return object([
                "id": ["type": "string", "description": "The id shown beside the project. Leave out for the open project."],
                "pinned": ["type": "boolean"],
            ], required: ["pinned"])
        case .writeModel:
            return object(["source": ["type": "string", "description": "The complete OpenSCAD text."], "expect": expect], required: ["source", "expect"])
        case .writeExactModel:
            return object(["source": ["type": "string", "description": "The complete TypeScript text."], "expect": expect], required: ["source", "expect"])
        case .editModel:
            let edit = object([
                "find": ["type": "string"], "replace": ["type": "string"],
                "file": ["type": "string", "description": "The path of the file to change in an assembly. Leave out for the file the model starts in."],
            ], required: ["find", "replace"])
            return object(["edits": ["type": "array", "items": edit], "expect": expect], required: ["edits", "expect"])
        case .writeAssembly:
            let file = object([
                "path": ["type": "string", "description": "Such as post.scad, core.field or shared/sizes.scad: letters, digits, - and _, ending in .scad, .field, .ts or .usda."],
                "text": ["type": "string", "description": "The complete text."],
            ], required: ["path", "text"])
            return object([
                "assembly": ["type": "string", "description": "The complete USDA text that places the parts. Needed when the project is not an assembly yet; leave it out when only files of parts change."],
                "files": ["type": "array", "items": file, "description": "Files to add or replace."],
                "remove": ["type": "array", "items": ["type": "string"], "description": "Paths of files to delete."],
                "expect": expect,
            ], required: ["files", "expect"])
        case .placeBeside:
            return object([
                "name": ["type": "string", "description": "What the person would call it, in sentence case. The name of a thing that is there already moves that one."],
                "file": ["type": "string", "description": "For a new thing: the path of its model, such as candlestick.scad, ending in .scad, .field, .ts or .usda. The file of a thing that is there makes another one like it."],
                "text": ["type": "string", "description": "The complete text of a new file."],
                "real_thing": ["type": "string", "enum": .array(RealThing.all.map { .string($0.id) }), "description": .string("A real thing the app has, instead of a file and a text. Take it rather than draw one: \(RealThing.brief).")],
                "beside": ["type": "string", "description": "The name of the thing it stands beside. Leave out for the model the project starts with."],
                "side": ["type": "string", "enum": .array(SceneSide.words.map { .string($0.word) }), "description": "Which side of that thing, as seen from the front, which faces -Y."],
                "gap": ["type": "number", "description": "Millimetres between the two."],
                "expecting": ["type": "string", "description": "What a picture of a correct result shows."],
            ], required: ["name", "side", "gap", "expecting"])
        case .changeThing:
            let share: JSONValue = ["type": "number", "minimum": 0, "maximum": 1]
            return object([
                "name": ["type": "string", "description": "What the thing is called now. Leave out for the model the project starts with."],
                "new_name": ["type": "string"],
                "colour": ["type": "string", "description": "As #rrggbb, or “own” to go back to the colours in its file."],
                "metalness": share, "roughness": share,
                "take_away": ["type": "boolean", "description": "Take it out of the scene. Its file stays in the project."],
            ], required: [])
        case .lookUpLibrary:
            return object(["query": ["type": "string", "description": "An exact name, such as screw_hole, for its arguments, or one or two words to search for."]], required: ["query"])
        case .setParameters:
            let value = object([
                "name": ["type": "string"],
                "value": ["type": "string", "description": "An OpenSCAD literal: 12.5, true, [10, 20, 5] or \"text\" with its quotes."],
            ], required: ["name", "value"])
            return object(["values": ["type": "array", "items": value]], required: ["values"])
        case .lookAtModel:
            let views = JSONValue.array(ViewDirection.allCases.map { .string($0.rawValue) })
            return object([
                "from": ["type": "string", "enum": views, "description": "The inside views cut the model, or the part, through its middle and take the near half away. Cut material shows in orange."],
                "part": ["type": "string", "description": "A part's name from the last result, for a close-up with everything else faded. Leave out for the whole model."],
                "expecting": ["type": "string", "description": "What this picture shows if the model is right."],
            ], required: ["from", "expecting"])
        case .show:
            let views = JSONValue.array(Destination.allCases.map { .string($0.rawValue) })
            return object([
                "view": ["type": "string", "enum": views],
                "part": ["type": "string", "description": "With the view of the model: a part from the list of parts, to show it alone and as large as fits. Leave out for the whole model."],
            ], required: ["view"])
        case .setAppearance:
            let choices = JSONValue.array(Appearance.allCases.map { .string($0.rawValue) })
            return object(["appearance": ["type": "string", "enum": choices]], required: ["appearance"])
        case .setChoices:
            return object([
                "kernel": ["type": "string", "enum": .array(Kernel.allCases.map { .string($0.rawValue) })],
                "design": ["type": "string", "enum": .array(DesignGoal.allCases.map { .string($0.rawValue) }), "description": "What models are designed for: like the real product, for a 3D printer, or cut and bent from sheet metal."],
                "model": ["type": "string", "description": "The model's name, such as GPT-6.2 Sol, or Auto, which picks a model for each request."],
                "effort": ["type": "string", "enum": .array(Effort.allCases.map { .string($0.rawValue) })],
                "lines": ["type": "boolean", "description": "Lines on the edges of the model."],
                "debugging": ["type": "boolean", "description": "Offer a debug zip of each project in its settings. It is a feature flag."],
                "github": ["type": "boolean", "description": "Offer a page in the settings to connect GitHub, open models from repositories and send changes back. It is a feature flag."],
                "grid": ["type": "boolean", "description": "The grid under the model."],
            ], required: [])
        case .setInstructions:
            return object([
                "place": ["type": "string", "enum": ["project", "everywhere"], "description": "Only the open project, or every project."],
                "text": ["type": "string", "description": "All of the instructions, in the person's words."],
            ], required: ["place", "text"])
        case .readModel:
            return object(["file": ["type": "string", "description": "The path of one file of an assembly, for its text alone."]], required: [])
        case .history:
            return object([
                "do": ["type": "string", "enum": .array(HistoryDeed.allCases.map { .string($0.rawValue) }), "description": "go_back makes the model what it was at a step. use_idea takes an idea into what it was started from."],
                "step": ["type": "integer", "description": "The number of a step in the list. Needed for go_back; with start_idea, the step to start from instead of now."],
                "name": ["type": "string", "description": "For start_idea: what to call it, in a few words and sentence case."],
                "idea": ["type": "string", "description": "For go_to_idea, use_idea and put_away: its name. The model itself is called Main."],
            ], required: ["do"])
        case .measureModel:
            return object(["part": ["type": "string", "description": "The name of one part. Leave out for the whole model."]], required: [])
        case .checkClaims:
            let point: JSONValue = ["type": "array", "items": ["type": "string"], "description": "X, Y and Z, each a number in millimetres or an expression with names from the model, such as bore / 2 + 4."]
            let size: JSONValue = ["type": "string", "description": "A number in millimetres or an expression with names from the model."]
            let motion: JSONValue = ["type": "string", "enum": ["turns", "slides", "comes_out", "goes_together", "tool_reaches"], "description": "In place of material, for something that moves. turns: the second of parts turns about the line from one point to another, by the right hand, from start to end, and keeps gap from the first on the whole way; with the line exactly in the axis of its pin. slides: the second of parts goes straight along by, and keeps gap from the first. comes_out: part leaves straight along toward and keeps gap from everything else, so it also goes in that way. goes_together: every part has a straight way in past those before it, with gap; the answer gives the order. tool_reaches: a round tool of diameter, which stands length out of its holder, gets to the point at from the side that toward points to, and touches nothing."]
            let made: JSONValue = ["type": "string", "enum": ["walls", "printed"], "description": "In place of material, for how it is made. walls: no wall or edge is thinner than least; an edge sharper than 60 degrees counts as thin. printed: with up on top nothing leans out by more than angle, so it needs no support; a bridge counts as leaning out. Give part to ask it of one part alone."]
            let angle: JSONValue = ["type": "string", "description": "Degrees, a number or an expression with names from the model."]
            let direction: JSONValue = ["type": "array", "items": ["type": "string"], "description": "X, Y and Z of a direction, such as 0, 0, 1 for up."]
            let claim: JSONValue = [
                "type": "object",
                "properties": [
                    "name": ["type": "string", "description": "What it means to the person, in one short plain sentence without names from the model: “The M5 bolt goes through”."],
                    "material": ["type": "string", "enum": ["none", "full", "all_within", "apart", "volume"], "description": "none: there is no material in the region, so something of that shape fits. full: the region is material all through. all_within: the whole model is within the region. Touching is allowed. apart: two parts keep a gap everywhere, so they do not touch or run into each other; give parts and gap, and no shape. volume: the material of the whole model comes to between least and most; give those two, and no shape."],
                    "motion": motion, "made": made,
                    "shape": ["type": "string", "enum": ["box", "bar", "ring", "ball"], "description": "bar is round, from one point to another that differs along one axis only. ring is a bar with a hole along it: the wall round a hole."],
                    "from": point, "to": point,
                    "center": ["type": "array", "items": ["type": "string"], "description": "For a ball, in place of from and to."],
                    "diameter": size,
                    "hole": ["type": "string", "description": "For a ring: how wide its hole is."],
                    "parts": ["type": "array", "items": ["type": "string"], "description": "For apart, turns and slides: the names of the two parts, the one that moves last, as measure_model gives them. What is joined to a part goes with it."],
                    "part": ["type": "string", "description": "For comes_out, walls and printed: the name of one part."],
                    "start": angle, "end": angle, "angle": angle,
                    "by": point, "at": point, "toward": direction, "up": direction,
                    "length": size, "holder": size,
                    "gap": ["type": "string", "description": "For apart and for motion: the least distance between them in millimetres, a number or an expression with names from the model."],
                    "least": ["type": "string", "description": "For volume: the least it may be in cubic millimetres. For walls: the thinnest a wall may be in millimetres."],
                    "most": ["type": "string", "description": "For volume: the most it may be in cubic millimetres."],
                ],
                "required": ["name"], "additionalProperties": false,
            ]
            return [
                "type": "object",
                "properties": [
                    "claims": ["type": "array", "items": claim, "description": "At most 8."],
                    "every_position": ["type": "boolean", "description": "Prove it for every position of all sliders at once, which works for models in .field files only. Leave out for the sliders as they are now."],
                ],
                "required": ["claims"], "additionalProperties": false,
            ]
        case .undo:
            return object([:], required: [])
        case .writeFeatures:
            // The core has it, as text: see `definitions(for:document:)`.
            return [:]
        }
    }

    var definition: JSONValue { ["name": .string(rawValue), "description": .string(summary), "input_schema": input] }
}

nonisolated extension AgentTool {
    static let stopped = "The person stopped this before it was done. Nothing was changed."
}

extension SceneAnswer? {
    /// Why a change was not made, for the agent that asked for it.
    var refusal: String? {
        switch self {
        case .landed, .unchanged, .started, .done: nil
        case .held: "The person is changing the same thing at this moment. Nothing was changed. Try it again."
        case .outOfDate: "The model was changed at this moment. Nothing was changed. Read it and try again."
        case .closed: "What is open now was used or put away, so nothing can be changed in it. Nothing was changed. Go to another idea or to Main first."
        case .conflict, .refused, nil: "That could not be done, and nothing was changed."
        }
    }
}

/// What the tool for the history does.
enum HistoryDeed: String, CaseIterable {
    case list
    case goBack = "go_back"
    case startIdea = "start_idea"
    case goToIdea = "go_to_idea"
    case useIdea = "use_idea"
    case putAway = "put_away"
}

/// What Rev0 does not make, in what a model is about to write (D178). A model can be long, so away from the main actor.
@concurrent private nonisolated func unmade(in input: JSONValue) async -> Refusal? {
    guard let text = try? JSONEncoder().encode(input) else { return nil }
    return refusalOfInput(input: String(decoding: text, as: UTF8.self))
}

/// Searches a few megabytes of text, so away from the main actor.
@concurrent private nonisolated func reference(for query: String) async -> String {
    libraryReference(query: query)
}

extension AppModel {
    /// Run one tool on the project of the assistant that called it. `work` remembers what it last saw of the model.
    func run(_ call: ToolCall, work: inout TurnWork, in session: AgentSession) async -> ToolResult {
        guard let tool = AgentTool(rawValue: call.name) else { return .failure("There is no tool named \(call.name).") }
        guard let input = call.input else { return .failure("The input was cut off. Send it again, shorter.") }
        if let refusal = await unmade(in: input) { return .failure(refusalBrief(refusal: refusal)) }

        switch tool {
        case .createProject:
            if await session.takesEarlyProject(), let document = session.document {
                work.saw(document)
                return ToolResult(text: "Created and opened, with the name “\(document.project.name)”. The model is empty.")
            }
            do {
                try await create(named: input["name"]?.string ?? "Untitled", in: session)
            } catch {
                return .failure(message(for: error))
            }
            work.saw(session.document)
            return ToolResult(text: "Created and opened. The model is empty.")
        case .openProject:
            guard let id = input["id"]?.string.flatMap(UUID.init(uuidString:)), let project = projects.first(where: { $0.id == id })
            else { return .failure("No project has that id.") }
            guard !project.isPaused else { return .failure("The person paused “\(project.name)”. Only they can resume it, in its settings.") }
            let early = await session.leavesEarlyProject()
            do { try await open(project, in: session) } catch { return .failure(message(for: error)) }
            if let early, early.id != project.id {
                session.bring(early.chat)
                await delete(early)
            }
            guard let document = session.document else { return .failure("The project did not open.") }
            work = TurnWork(base: 0, isBrief: work.isBrief, seen: work.seen == nil ? nil : [:], author: work.author, isPutDown: work.isPutDown, isAlone: work.isAlone)
            return await report(on: document, work: &work, withSource: true)
        case .pinProject:
            guard let isPinned = input["pinned"]?.bool else { return .failure("Say whether it is pinned.") }
            let id = input["id"]?.string.flatMap(UUID.init(uuidString:)) ?? session.document?.id
            guard let project = projects.first(where: { $0.id == id }) else { return .failure("No project has that id.") }
            await pin(project, isPinned)
            return ToolResult(text: "“\(project.name)” is \(isPinned ? "pinned" : "not pinned").")
        case .show:
            guard let destination = input["view"]?.string.flatMap(Destination.init(rawValue:)) else { return .failure("Unknown view.") }
            // The screen is the person's own while they are elsewhere.
            guard session === agent else { return .failure("The person is in another part of the app, so nothing was shown. Go on without it.") }
            guard destination != .room || RoomCamera.isSupported else { return .failure("This \(ThisDevice.name) cannot show a model in the room. An iPhone or an iPad can.") }
            guard await go(to: destination) else { return .failure("Open or create a project first.") }
            if destination == .model, let document {
                await document.settled()
                let part = input["part"]?.string ?? ""
                guard document.showAlone(partTitled: part) else {
                    return .failure("There is no part “\(part)” to show alone. There are: \(document.listedTitles.joined(separator: ", ")).")
                }
            }
            return ToolResult(text: "Done.")
        case .setAppearance:
            guard let choice = input["appearance"]?.string.flatMap(Appearance.init(rawValue:)) else { return .failure("Unknown appearance.") }
            appearance = choice
            return ToolResult(text: "Done.")
        case .setChoices:
            if let named = input["model"]?.string, named.lowercased() == "auto" {
                choose(nil, for: session.document?.id)
            } else if let named = input["model"]?.string, !named.isEmpty {
                let all = models.models + models.deviceModels
                guard let model = all.first(where: { $0.name.localizedCaseInsensitiveContains(named) }) else {
                    return .failure("There is no such model. There are: \(all.map(\.name).joined(separator: ", ")).")
                }
                let reason = ModelCatalog.isOnDevice(model.id) ? models.trouble(with: model.id, content.pack) : content.pack.pause(of: model.id)?.reason
                if let reason { return .failure("\(model.name) cannot answer now. \(reason)") }
                choose(model.id, for: session.document?.id)
            }
            if let choice = input["kernel"]?.string.flatMap(Kernel.init(rawValue:)) { kernel = choice }
            if let choice = input["design"]?.string.flatMap(DesignGoal.init(rawValue:)) {
                if let id = session.document?.id { choose(choice, for: id) } else { usualDesign = choice }
            }
            let model = models.inUse(content.pack, in: session.document?.about)
            if let effort = input["effort"]?.string.flatMap(Effort.init(rawValue:)) {
                guard models.levels(of: model).contains(effort) else {
                    return .failure("\(models.name(of: model)) takes \(models.levels(of: model).map(\.rawValue).joined(separator: ", ")).")
                }
                choose(effort, for: session.document?.id)
            }
            if let lines = input["lines"]?.bool { showsLines = lines }
            if let debugging = input["debugging"]?.bool { turn(.debugging, on: debugging) }
            if let github = input["github"]?.bool { turn(.github, on: github) }
            if let grid = input["grid"]?.bool { showsGrid = grid }
            let answers = models.choice(content.pack, in: session.document?.about) == nil ? "the model Auto picks for it" : models.name(of: model)
            return ToolResult(text: "New models: \(kernel.title). \(design(in: session.document).brief) The next request goes to \(answers) with \(models.effort(in: content.pack, for: model, of: session.document?.project).rawValue) effort. Lines are \(showsLines ? "on" : "off") and the grid is \(showsGrid ? "on" : "off").")
        case .setInstructions:
            guard let text = input["text"]?.string, text.count <= Self.longestInstructions else {
                return .failure("Give the text, in at most \(Self.longestInstructions) characters.")
            }
            if input["place"]?.string == "everywhere" {
                instructions = text
            } else {
                guard let document = session.document else { return .failure("No project is open. Create or open one first, or write it down for every project.") }
                await note(document.id) { $0.instructions = text.isEmpty ? nil : text }
            }
            return ToolResult(text: "Written down.")
        case .lookUpLibrary:
            return ToolResult(text: await reference(for: input["query"]?.string ?? ""))
        case .writeFeatures: return await writeFeatures(input, work: &work, in: session)
        default: break
        }

        if session.document == nil { await session.placed() }
        guard let document = session.document else { return .failure("No project is open. Create or open one first.") }
        // It was made after the assistant was told that there is none. An empty model has nothing to overlook.
        if work.base == 0, document.isEmpty { work.saw(document) }
        switch tool {
        case .renameProject:
            rename(document, to: input["name"]?.string ?? "")
            return ToolResult(text: "The project is now called \(document.project.name).")
        case .readModel:
            guard let named = input["file"]?.string, !named.isEmpty else { return await report(on: document, work: &work, withSource: true) }
            // It is told what is recorded, never what a hand still holds.
            await document.handLifted()
            await document.caughtUp()
            guard let file = document.file(at: named) else { return .failure(document.noFile(at: named)) }
            work.seen?[file.path] = document.versions[file.path]
            work.texts?[file.path] = file.text
            work.unread.remove(file.path)
            // The rest of the model was not read again, so this does not make an older view of it current.
            return ToolResult(text: "<file path=\"\(file.path)\">\n\(file.text)\n</file>")
        case .measureModel:
            await document.atRest()
            guard !document.isEmpty else { return .failure("There is nothing to measure yet.") }
            let part: InspectedPart?
            switch await inspected(input["part"]?.string, of: document) {
            case .success(let found): part = found
            case .failure(let refusal): return .failure(refusal.words)
            }
            var result = await report(on: document, work: &work, withSource: false)
            await document.weigh()
            if let weighing = document.weighing { result.text += "\n\(weighing.report)" }
            if let part {
                let size = zip(part.min, part.max).map { writtenNumber(number: $1 - $0) }.joined(separator: " × ")
                let words = "\nThe part \(part.name) is \(size) mm, with its lowest corner at (\(part.min.map(writtenNumber).joined(separator: ", ")))."
                result.text += words
                result.measured?.text += words
            }
            return result
        case .lookAtModel:
            let direction = input["from"]?.string.flatMap(ViewDirection.init(rawValue:)) ?? .corner
            let part: InspectedPart?
            switch await inspected(input["part"]?.string, of: document) {
            case .success(let found): part = found
            case .failure(let refusal): return .failure(refusal.words)
            }
            return await look(at: document, from: direction, part: part, expecting: input["expecting"]?.string ?? "")
                ?? .failure("There is nothing to look at yet.")
        case .checkClaims: return await checkClaims(input, in: document)
        case .placeBeside: return await place(input, in: document, work: &work)
        case .changeThing: return await changeThing(input, in: document, work: &work)
        case .history: return await goThroughHistory(input, in: document, work: &work)
        case .undo: return await takeBack(in: document, work: &work)
        default: break
        }

        // From here on the tool changes the model, so it must have seen the newest one. Among several agents it must have
        // seen the newest of what it writes, so that two of them can work on different parts at the same time.
        await document.caughtUp()
        guard !work.isStopped else { return .failure(AgentTool.stopped) }
        guard work.seen != nil || editIsCurrent(base: work.base, current: document.revision) else {
            return await refused("the person changed the model while you were working", on: document, work: &work)
        }
        let before = document.scene?.build.instances
        let (revision, earlier, shown, former) = (document.revision, work, document.version, document.snapshot)
        /// What the scene says to it. A change that did not land was not made.
        func refusal(_ answer: Task<SceneAnswer?, Never>?, undoneBy inverse: SceneChange) async -> ToolResult? {
            guard let answer else { return nil }
            let came = await answer.value
            guard let why = came.refusal else {
                work.landed(came, on: shown, of: document, undoneBy: inverse)
                return nil
            }
            work = earlier
            if case .outOfDate = came { return await refused("the model was changed at this moment", on: document, work: &work) }
            return .failure(why)
        }
        var written = revision
        if tool == .setParameters {
            var values: [String: String] = [:]
            for value in input["values"]?.array ?? [] {
                if let name = value["name"]?.string { values[name] = value["value"]?.string ?? value["value"]?.number.map(writtenNumber) }
            }
            if let seen = work.seen, !document.takes((Array(values.keys) + document.variants).map { "=\($0)" }, seen: seen) {
                return await refused("the person or another agent changed one of these values, or a choice that they go by, after you read it", on: document, work: &work)
            }
            let (unknown, answer) = document.set(values, by: work.author)
            work.wrote(document, after: revision)
            if let refusal = await refusal(answer, undoneBy: document.change(backTo: former)) { return refusal }
            guard unknown.isEmpty else {
                var result = await report(on: document, work: &work, withSource: false)
                result.text = "There is no parameter named \(unknown.joined(separator: ", ")).\n" + result.text
                result.failed = true
                return result
            }
        } else {
            let next: (files: [String: String], start: String)
            switch rewritten(document, by: tool, input) {
            case .success(let files): next = files
            case .failure(let refusal): return .failure(refusal.words)
            }
            if let seen = work.seen, !document.takes(next.files, seen: seen) {
                return await refused("the person or another agent changed what this writes after you read it", on: document, work: &work)
            }
            if let path = document.changed(by: next.files).first(where: work.unread.contains) {
                return .failure("You have not read \(path) as it is now. Read it with read_model first. Nothing was changed.")
            }
            let answer = document.write(next.files, start: next.start, by: work.author)
            work.wrote(document, after: revision)
            written = document.revision
            if let refusal = await refusal(answer, undoneBy: document.change(backTo: former)) { return refusal }
        }
        if tool != .setParameters, let expect = input["expect"] {
            work.expectation = Expectation(size: expect["size"]?.array?.compactMap(\.number) ?? [], bodies: expect["bodies"]?.number.flatMap { UInt32(exactly: $0) })
            work.expectedAt = written
            work.look = expect["look"]?.string ?? ""
        }
        var result = await report(on: document, work: &work, withSource: false)
        guard !result.failed else { return result }
        if before == document.scene?.build.instances {
            result.text += "\nNothing visible changed: every shape, place and colour is the same as before."
        } else if tool != .setParameters, !work.isBrief, let seen = await look(at: document, from: .corner, part: nil, expecting: work.look) {
            // Sent along at once: asking for it would cost another round.
            result.text += "\n\n" + seen.text
            (result.image, result.sight) = (seen.image, seen.sight)
        }
        return result
    }

    /// The assistant says what it means to be true, and the core proves or refuses it (D490 to D497). The person reads what was
    /// looked at beside the assistant's own words for it.
    private func checkClaims(_ input: JSONValue, in document: ModelDocument) async -> ToolResult {
        switch claimsAsked(input: input.text) {
        case .unclear(let reason): return .failure(reason)
        case .asked(let claims, let everywhere):
            await document.settled()
            await document.atRest()
            guard !document.isEmpty else { return .failure("There is no model to check yet.") }
            guard document.failure == nil else { return .failure("The model does not build, so nothing can be said about it.") }
            do {
                let checked = try await document.engine.check(claims, source: document.source, overrides: document.overrideList, everywhere: everywhere)
                let told = claimsTold(checked: checked)
                return ToolResult(text: told.agent, told: (told.title, told.person))
            } catch {
                return .failure("It could not be checked. \(message(for: error))")
            }
        }
    }

    /// The model is not what whoever asked had read. They get it as it is now.
    private func refused(_ why: String, on document: ModelDocument, work: inout TurnWork) async -> ToolResult {
        var result = await report(on: document, work: &work, withSource: true)
        result.text = "Not applied: \(why). This is the model now.\n" + result.text
        result.failed = true
        return result
    }

    /// Beside others the newest change of all may be somebody else's, so each takes back only its own. What it changed before
    /// the project was closed and opened again cannot be told apart any more.
    private func takeBack(in document: ModelDocument, work: inout TurnWork) async -> ToolResult {
        work.own.removeAll { !$0.isOf(document) }
        guard let last = work.own.last, let author = work.author else {
            guard work.isAlone else { return .failure("None of your own changes is left to take back, and the newest change may be another agent's. Change back what is meant by yourself, or say in your report what to take back.") }
            // Nobody else is at work, so the newest change of all is the one that is meant.
            let steps = await document.past().steps
            let before = steps.indices.filter { steps[$0].counts }.dropFirst().first
            guard let before else { return .failure("There is nothing to take back.") }
            return await goThroughHistory(["do": .string(HistoryDeed.goBack.rawValue), "step": .number(Double(steps.count - before))], in: document, work: &work)
        }
        await document.caughtUp()
        guard !work.isStopped else { return .failure(AgentTool.stopped) }
        guard last.view == document.view else { return .failure("You changed that in another idea than the one that is open. Nothing was changed.") }
        let answer = await document.takeBack(last, by: author)
        if case .outOfDate = answer { return await refused("the person or another agent has changed the same since, and that would be lost", on: document, work: &work) }
        if let why = answer.refusal { return .failure(why) }
        work.tookBack(in: document)
        work.expectation = nil
        return await report(on: document, work: &work, withSource: true)
    }

    private func goThroughHistory(_ input: JSONValue, in document: ModelDocument, work: inout TurnWork) async -> ToolResult {
        guard let deed = input["do"]?.string.flatMap(HistoryDeed.init(rawValue:)) else { return .failure("Say what to do.") }
        let past = await document.past()
        // A new step does not change the numbers of those before it.
        let steps = Array(past.steps.reversed())
        func title(_ view: SceneViewed) -> String { view.name ?? "Main" }
        func list() -> String {
            let ideas = past.views.map { view in
                let state = switch view.end {
                case .givenUp: ", put away"
                case .takenInto: ", used"
                case nil: ""
                }
                return "- \(title(view))\(state)\(view.view == document.view ? ", open now" : "")"
            }
            let lines = steps.enumerated().map { place, step in
                let who = step.isOpening ? "" : step.agents.isEmpty ? " (the person)" : " (\(step.agents.joined(separator: ", ")))"
                let what = step.isOpening ? "how it began" : document.words(for: step.things)
                return "\(place + 1). \(what)\(who)\(document.request(of: step).map { ", for “\($0.prefix(120))”" } ?? "")\(step.counts ? "" : ", taken back")"
            }
            let shown = lines.suffix(40)
            let left = lines.count - shown.count
            return "Ideas:\n\(ideas.joined(separator: "\n"))\nSteps of what is open now, the newest last:\n"
                + (left > 0 ? "(\(left) older ones are left out.)\n" : "") + shown.joined(separator: "\n")
        }
        var version: String?
        if let step = input["step"]?.number {
            guard let place = Int(exactly: step), steps.indices.contains(place - 1) else { return .failure("There is no step \(writtenNumber(number: step)).\n\(list())") }
            version = steps[place - 1].version
        }
        var idea: SceneViewed?
        if let name = input["idea"]?.string, !name.isEmpty {
            // Two can have one name when the person gave it twice. The one that is still open is meant.
            let named = past.views.filter { title($0).localizedCaseInsensitiveCompare(name) == .orderedSame }
            idea = named.last { $0.end == nil } ?? named.last
            guard idea != nil else { return .failure("No idea is called “\(name)”.\n\(list())") }
        }

        /// Where all was so already there is no step, and Undo would take back the one before. It acts on what is open.
        func undoes(_ answer: SceneAnswer?) -> String {
            switch answer {
            case .landed(let view, _, _) where view != document.view: " It is in “\(past.views.first { $0.view == view }.map(title) ?? "Main")” now, and Undo takes it back there."
            case .landed: " Undo takes this back."
            default: " Nothing had to be changed for it."
            }
        }
        guard deed == .list || !work.isStopped else { return .failure(AgentTool.stopped) }
        // Another idea would come under the person's finger.
        if deed != .list, deed != .goBack, document.isHeld { return .failure("The person is changing the model at this moment. Nothing was done. Try it again.") }
        let answer: SceneAnswer?
        var done: String
        switch deed {
        case .list: return ToolResult(text: list())
        case .goBack:
            guard let version else { return .failure("Say which step.\n\(list())") }
            guard editIsCurrent(base: work.base, current: document.revision) else {
                var result = await report(on: document, work: &work, withSource: true)
                result.text = "Nothing was done: the person changed the model while you were working. This is the model now.\n" + result.text
                result.failed = true
                return result
            }
            guard !work.version.isEmpty || work.seen == nil else {
                var result = await report(on: document, work: &work, withSource: true)
                result.text = "Nothing was done, because you have not seen the model yet, and going back takes away what came after that step. This is the model now.\n" + result.text
                result.failed = true
                return result
            }
            answer = if let author = work.author { await document.goBack(to: version, from: work.seenVersion(of: document), by: author) } else { await document.goBack(to: version) }
            done = "The model is what it was at that step.\(undoes(answer))"
        case .startIdea:
            guard let name = input["name"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { return .failure("Give it a name.") }
            guard !past.views.contains(where: { title($0).localizedCaseInsensitiveCompare(name) == .orderedSame }) else {
                return .failure("There is a “\(name)” already. Take another name, or go to that one.")
            }
            answer = await document.startIdea(named: name, from: version, by: work.author) ? .done : nil
            done = "The idea “\(name)” is open now, and what you do next lands in it."
        case .goToIdea:
            guard let idea else { return .failure("Say which idea.\n\(list())") }
            guard idea.end == nil else { return .failure("“\(title(idea))” was used or put away, so it cannot be changed. To go on from it, the person can open it in the history and start an idea there.") }
            await document.show(idea.view)
            answer = document.view == idea.view ? .done : nil
            done = "“\(title(idea))” is open now, and what you do next lands in it."
        case .useIdea, .putAway:
            guard let idea, idea.name != nil else { return .failure("Say which idea. Main itself can be neither used nor put away.\n\(list())") }
            if deed == .useIdea {
                answer = await document.use(idea.view, by: work.author)
                done = "“\(title(idea))” was used.\(undoes(answer))"
            } else {
                guard idea.end == nil else { return .failure("“\(title(idea))” is not open any more.") }
                answer = await document.putAway(idea.view, by: work.author)
                if document.isFixed { await document.goOn() }
                done = "“\(title(idea))” is put away. The person can still look at it and use it."
            }
            done += " Open now: \(document.idea ?? "Main")."
        }
        switch answer {
        case .landed, .unchanged, .started, .done: break
        case .conflict(let things):
            return .failure("Nothing was done: \(document.words(for: things)) changed in the idea and in what it was started from. Ask the person which one to keep. They can choose the idea's in the history, with “Use this idea”.")
        case .held: return .failure("The person is changing the model at this moment. Nothing was done. Try it again.")
        case .outOfDate:
            var result = await report(on: document, work: &work, withSource: true)
            result.text = "Nothing was done, because the model changed since you read it. This is the model now.\n" + result.text
            result.failed = true
            return result
        case .closed, .refused, nil: return .failure("That could not be done, and nothing was changed.")
        }
        work.expectation = nil
        var result = await report(on: document, work: &work, withSource: true)
        result.text = done + "\n" + result.text
        return result
    }

    /// The scene itself makes sure that nothing it goes by has changed, so this needs no newest view of the model.
    private func place(_ input: JSONValue, in document: ModelDocument, work: inout TurnWork) async -> ToolResult {
        guard !document.isEmpty, let first = document.items.first else { return .failure("There is nothing to stand beside yet. Make the model first.") }
        guard let name = input["name"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty,
              let side = SceneSide.words.first(where: { $0.word == input["side"]?.string }), let gap = input["gap"]?.number
        else { return .failure("Give a name, a side and a gap.") }
        var other = first
        if let beside = input["beside"]?.string, !beside.isEmpty {
            guard let found = document.thing(called: beside) else { return .failure(document.nothing(called: beside)) }
            other = found
        }
        let there = document.thing(called: name)
        let placing: ScenePlacing.Thing
        var files: [ProjectFile] = []
        if let wanted = input["real_thing"]?.string, !wanted.isEmpty {
            guard there == nil else { return .failure("There is a “\(name)” already. Leave out real_thing to move it, or give the new one another name.") }
            guard let thing = RealThing.with(id: wanted), let copies = await thing.copies(for: document.files) else { return .failure("There is no real thing “\(wanted)”. Nothing was changed.") }
            files = copies.files
            placing = .new(name: name, path: copies.path, files: files, traits: [])
        } else if let named = input["file"]?.string, !named.isEmpty {
            guard there == nil else { return .failure("There is a “\(name)” already. Leave out file and text to move it, or give the new one another name.") }
            guard let path = modelPath(path: named) else { return .failure("\(message(for: AssemblyError.badPath(named))) Nothing was changed.") }
            let text = input["text"]?.string
            guard text != nil || document.files[path] != nil else { return .failure("\(document.noFile(at: path)) Give the text of a new one.") }
            files = text.map { [ProjectFile(path: path, bytes: Data($0.utf8))] } ?? []
            placing = .new(name: name, path: path, files: files, traits: [])
        } else {
            guard let there else { return .failure(document.nothing(called: name)) }
            guard there.item != other.item else { return .failure("“\(name)” cannot stand beside itself.") }
            placing = .there(item: there.item)
        }
        let revision = document.revision
        let besides = document.title(of: other)
        func title(_ item: String) -> String { document.items.first { $0.item == item }.map(document.title) ?? name }
        switch await document.place(ScenePlacing(thing: placing, beside: other.item, side: side.side, gap: gap), by: work.author, while: { [work] in !work.isStopped }) {
        case .notWanted: return .failure(AgentTool.stopped)
        case .nowhere(.tooNarrow(let item, let lacks)):
            return .failure("It does not fit there: “\(title(item))” is in the way, and \(writtenNumber(number: lacks)) mm are missing. Nothing was changed. Take another side or a smaller gap, or move that thing first.")
        case .nowhere(.noBox(let item, let trouble)):
            return .failure("“\(title(item))” \(trouble.map { "does not build. \($0)" } ?? "has nothing solid in it.")\nNothing was changed.")
        case .nowhere: return .failure("One of the two is gone. Nothing was changed.")
        case .taken: return .failure("Another file has this path already. Take another path, or leave out text to use that file. Nothing was changed.")
        case .held: return .failure("The person or another agent is changing the scene at this moment. Nothing was changed. Try it again.")
        case .impossible: return .failure("It could not be placed. Nothing was changed.")
        case .done(let proposal, let answer):
            work.wrote(document, after: revision, answer, on: proposal.version, files: files.map(\.path))
            work.landed(answer, on: proposal.version, of: document, undoneBy: .of(proposal.item, proposal.former))
            if input["real_thing"] != nil { await document.showAll() }
            var result = await report(on: document, work: &work, withSource: !work.hasSeenAll(of: document))
            let name = there.map(document.title) ?? name
            let measures = proposal.size.map(writtenNumber).joined(separator: " × ")
            let placed = ["“\(name)” stands \(side.phrase) “\(besides)”, \(writtenNumber(number: max(gap, 0))) mm away. It is \(measures) mm."]
            let unseen = proposal.unseen.isEmpty ? [] : [
                "NOT CHECKED against \(proposal.unseen.map { "“\($0)”" }.joined(separator: ", ")): it, or a part of it, has no shape now, so nobody can say where it stands."
            ]
            result.text = (placed + unseen + proposal.wrong.map { "PROBLEM with its shape: \($0)" } + [result.text]).joined(separator: "\n")
            if !result.failed, !work.isBrief, let seen = await look(at: document, from: .corner, part: nil, expecting: input["expecting"]?.string ?? "") {
                result.text += "\n\n" + seen.text
                (result.image, result.sight) = (seen.image, seen.sight)
            }
            return result
        }
    }

    /// A thing as a whole. Nothing is built by this.
    private func changeThing(_ input: JSONValue, in document: ModelDocument, work: inout TurnWork) async -> ToolResult {
        guard let first = document.items.first, !document.isEmpty else { return .failure("There is nothing in the scene yet. Make the model first.") }
        var item = first
        if let name = input["name"]?.string, !name.isEmpty {
            guard let found = document.thing(called: name) else { return .failure(document.nothing(called: name)) }
            item = found
        }
        let title = document.title(of: item)
        var traits: [SceneTrait] = [], done: [String] = []
        if input["take_away"]?.bool == true {
            guard item != first else { return .failure("The project starts with “\(title)”, so it cannot be taken away. Nothing was changed.") }
            (traits, done) = ([.there(is: false)], ["“\(title)” is taken away. Its file \(item.model) is still in the project."])
        } else {
            let share = (metalness: input["metalness"]?.number, roughness: input["roughness"]?.number)
            let colour = input["colour"]?.string.flatMap { $0.isEmpty ? nil : $0 }
            if colour == "own" {
                traits.append(.finish(finish: nil))
                done.append("“\(title)” has the colours in its file.")
            } else if colour != nil || share.metalness != nil || share.roughness != nil {
                guard let shade = colour.map(SceneFinish.colour(written:)) ?? item.finish?.colour else {
                    return .failure("Give a colour as #rrggbb. Nothing was changed.")
                }
                let finish = SceneFinish(
                    colour: shade, metalness: share.metalness ?? item.finish?.metalness ?? 0, roughness: share.roughness ?? item.finish?.roughness ?? 0.5
                )
                traits.append(.finish(finish: finish))
                done.append("“\(title)” has the new finish.")
            }
            if let name = input["new_name"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
                guard item != first else { return .failure("“\(title)” goes by the project's name. Use rename_project. Nothing was changed.") }
                guard document.thing(called: name).map({ $0.item == item.item }) ?? true else {
                    return .failure("Something is called “\(name)” already. Nothing was changed.")
                }
                traits.append(.name(name: name))
                done.append("“\(title)” is called “\(name)” now.")
            }
        }
        guard !traits.isEmpty else { return .failure("Say what to change: a colour, a finish, a new name, or take_away.") }
        let revision = document.revision
        await document.caughtUp()
        guard !work.isStopped else { return .failure(AgentTool.stopped) }
        let seen = work.seenVersion(of: document)
        let answer = await document.change(item, traits, by: work.author.map { ($0, seen) })
        switch answer {
        case .landed:
            work.wrote(document, after: revision, answer, on: seen)
            let former: [SceneTrait] = traits.compactMap { trait in
                switch trait {
                case .there: .there(is: true)
                case .name: .name(name: item.name)
                case .finish: .finish(finish: item.finish)
                case .model, .place, .value: nil
                }
            }
            work.landed(answer, on: seen, of: document, undoneBy: .of(item.item, former))
        case .unchanged: done = ["“\(title)” was like that already."]
        case .held: return .failure("The person or another agent is changing it at this moment. Nothing was changed. Try it again.")
        case .outOfDate:
            var result = await report(on: document, work: &work, withSource: true)
            result.text = "Not applied: “\(title)” was changed since you last saw the whole scene, by somebody else or by yourself. This is the scene now.\n" + result.text
            result.failed = true
            return result
        case .done, .started, .closed, .conflict, .refused, nil: return .failure("That could not be done, and nothing was changed.")
        }
        var result = await report(on: document, work: &work, withSource: !work.hasSeenAll(of: document))
        result.text = (done + [result.text]).joined(separator: "\n")
        return result
    }

    private struct NotWritten: Error { var words: String }

    /// The part a tool names, as it is measured now. `nil` when it names none.
    private func inspected(_ name: String?, of document: ModelDocument) async -> Result<InspectedPart?, NotWritten> {
        guard let name, !name.isEmpty else { return .success(nil) }
        await document.atRest()
        let parts = (try? await document.engine.inspect(source: document.source, overrides: document.overrideList, expected: nil))?.parts ?? []
        guard let part = parts.first(where: { $0.name == name }) ?? InspectedPart(statement: name, in: parts) else {
            return .failure(.init(words: "No part is called \(name). The parts are: \(parts.prefix(40).map(\.name).joined(separator: ", "))."))
        }
        return .success(part)
    }

    /// The model's files as a tool wants them. Nothing is changed yet.
    private func rewritten(
        _ document: ModelDocument, by tool: AgentTool, _ input: JSONValue
    ) -> Result<(files: [String: String], start: String), NotWritten> {
        let isAnAssembly = "This project is an assembly of several models. Use write_assembly or edit_model, or create a project for a new model."
        switch tool {
        case .writeModel:
            guard let source = input["source"]?.string, !source.isEmpty else { return .failure(.init(words: "The model was empty.")) }
            guard !document.project.isAssembly else { return .failure(.init(words: isAnAssembly)) }
            guard kernel != .replicad || !document.isEmpty else { return .failure(.init(words: "The person chose exact models. Use write_exact_model.")) }
            // Someone who picked OpenSCAD may want an exact model made again in it.
            guard !document.project.isExact || document.isEmpty || kernel == .openscad else {
                return .failure(.init(words: "This project is an exact model. Use write_exact_model or edit_model, or create a project for a new model."))
            }
            return .success(document.replaced(by: source, startingIn: Project.defaultEntry))
        case .writeExactModel:
            guard let source = input["source"]?.string, !source.isEmpty else { return .failure(.init(words: "The model was empty.")) }
            guard !document.project.isAssembly else { return .failure(.init(words: isAnAssembly)) }
            guard kernel != .openscad || !document.isEmpty else {
                return .failure(.init(words: "The person chose OpenSCAD for new models. Use write_model."))
            }
            return .success(document.replaced(by: source, startingIn: Project.exactEntry))
        case .writeAssembly:
            do { return .success(try document.assembled(from: input)) } catch {
                return .failure(.init(words: "\(message(for: error)) Nothing was changed."))
            }
        default:
            var files = document.files
            for edit in input["edits"]?.array ?? [] {
                guard let find = edit["find"]?.string, !find.isEmpty, let replace = edit["replace"]?.string else {
                    return .failure(.init(words: "Each edit needs `find` and `replace`. Nothing was changed."))
                }
                let named = edit["file"]?.string.flatMap { $0.isEmpty ? nil : $0 } ?? document.project.start
                guard let path = document.file(at: named)?.path, var text = files[path] else {
                    return .failure(.init(words: "\(document.noFile(at: named)) Nothing was changed."))
                }
                let places = text.ranges(of: find)
                guard places.count == 1, let place = places.first else {
                    return .failure(.init(words: "This text occurs \(places.count) times in \(path), not once. Nothing was changed.\n\(find)"))
                }
                text.replaceSubrange(place, with: replace)
                files[path] = text
            }
            return .success((files, document.project.start))
        }
    }

    /// Wait for the build, measure it and describe it. It is told what is recorded, never what a hand still holds.
    func report(on document: ModelDocument, work: inout TurnWork, withSource: Bool) async -> ToolResult {
        await document.settled()
        await document.atRest()
        let recorded = await document.recorded()
        // One that has no room for the text goes by the names, values, places and finishes, which are in every report.
        let isWhole = withSource && !work.isBrief
        work.saw(recorded, of: document, whole: withSource || work.isBrief)
        var result = ToolResult(text: document.summary(isWhole ? .source : .values, of: recorded), failed: document.failure != nil)
        guard !result.failed, !document.isEmpty else { return result }
        do {
            let (expected, before) = (work.expected(at: document.revision), document.stamp)
            let found = try await document.engine.inspect(source: document.source, overrides: document.overrideList, expected: expected).report(for: design(in: document))
            result.text += "\n" + found
            result.measured = Measured(text: found, before: before, after: document.stamp)
            if (document.scene?.build.milliseconds ?? 0) >= Self.slowBuild {
                result.text += "\nNOT CHECKED: it builds too slowly to try its sliders at both ends."
            }
        } catch {
            result.text += "\nIt could not be measured. \(message(for: error))"
        }
        return result
    }

    /// A picture with what is needed to read it: which way is which, how wide it is and what was expected.
    ///
    /// A model tends to approve of its own work. Its expectation was written before it saw the picture, and the
    /// words beside the picture ask for the differences first.
    func look(at document: ModelDocument, from direction: ViewDirection, part: InspectedPart?, expecting: String) async -> ToolResult? {
        // While it is made the person can go on, and the picture still shows the version that it says.
        guard !document.isEmpty, let (still, version) = await document.still() else { return nil }
        let missing = still.missing.map { "NOT IN THE PICTURE, because it does not build: \($0)" }.joined(separator: "\n")
        guard let scene = still.scene else { return still.missing.isEmpty ? nil : ToolResult.failure("There is no picture.\n" + missing) }
        // The system takes the GPU away from an app that has left the screen.
        guard UIApplication.shared.applicationState != .background else {
            return ToolResult(text: "There is no picture, because the person is in another app and the model cannot be drawn until they are back. Go by the measurements.")
        }
        guard let picture = await renderer?.closeUp(of: scene, from: direction, part: part, size: 768) else { return nil }
        let subject = part.map { "\($0.name), with the rest faded," } ?? "The whole model"
        var text = "\(subject) \(direction.caption). The picture is \(writtenNumber(number: Double(picture.width.rounded()))) mm wide at its middle."
        if !expecting.isEmpty { text += " You expected: \(expecting)" }
        if !missing.isEmpty { text += "\n" + missing }
        for problem in scene.build.degradations { text += "\nPROBLEM, a shape in the picture is wrong: \(problem)" }
        text += "\nLook at it as an inspector who did not make it. Find what differs from the request first: missing or misplaced features, pieces that float or run into each other, wrong proportions, rough or broken surfaces."
        let sight = Vantage(version: version, direction: direction, low: picture.low, high: picture.high)
        return ToolResult(text: text, image: picture.data, sight: sight)
    }
}

private extension InspectedPart {
    /// One statement that draws several pieces makes `lid 1` and `lid 2`; “lid” means all of them.
    init?(statement name: String, in parts: [InspectedPart]) {
        let pieces = parts.filter { $0.name.hasPrefix(name + " ") && UInt($0.name.dropFirst(name.count + 1)) != nil }
        guard var whole = pieces.first else { return nil }
        for piece in pieces.dropFirst() {
            whole.min = zip(whole.min, piece.min).map { Swift.min($0, $1) }
            whole.max = zip(whole.max, piece.max).map { Swift.max($0, $1) }
        }
        whole.name = name
        self = whole
    }
}

extension ModelDocument {
    func summary(withSource: Bool) -> String { summary(withSource ? .source : .values) }

    /// The model as the assistant reads it: as it is recorded, or else as it is on the screen.
    func summary(_ detail: ModelDetail, of recorded: ScenePlain? = nil) -> String {
        var lines: [String] = []
        let items = recorded?.items ?? self.items
        let start = recorded?.start ?? project.start, overrides = recorded?.overrides ?? project.overrides
        if let failure {
            lines.append("It does not build. \(failure)" + (scene == nil ? "" : "\nThe person still sees the last version that did."))
        } else if let build = scene?.build, let bounds = build.bounds {
            let size = zip(bounds.min, bounds.max).map { writtenNumber(number: $1 - $0) }.joined(separator: " × ")
            let low = bounds.min.map(writtenNumber).joined(separator: ", ")
            lines.append("Built: \(size) mm, lowest corner at (\(low)), drawn in \(build.instances.count) pieces.")
            if !build.parts.isEmpty {
                let parts = build.parts.prefix(60).map { $0.names.count == 1 ? nameWords(name: $0.title) : "\(nameWords(name: $0.title)) × \($0.names.count)" }
                lines.append("Parts: \(parts.joined(separator: ", "))\(build.parts.count > 60 ? " and \(build.parts.count - 60) more kinds" : "").")
            }
            // A wrong boolean must never pass for a good one.
            lines += build.degradations.map { "PROBLEM, the shape on screen is wrong: \($0)" }
            lines += build.warnings.prefix(10).map { "Warning: \($0)" }
        } else {
            lines.append("The model is empty.")
        }
        if project.isAssembly {
            lines.append("It is an OpenUSD assembly. It starts in \(start) and its other files are \((recorded?.files ?? files).keys.filter { $0 != start }.sorted().joined(separator: ", ")). A parameter such as Core.cell is a value of the part Core.")
        }
        if items.count > 1 {
            let others = items.dropFirst().map { "“\(title(of: $0))” from \($0.model)\(Self.traits(of: $0))" }
            lines.append("In the scene beside “\(project.name)”: \(others.joined(separator: ", ")). The size above is of all of them together, and what is measured below is of “\(project.name)” alone.")
        }
        if let first = items.first {
            let traits = Self.traits(of: first)
            if !traits.isEmpty { lines.append("“\(project.name)” itself is\(traits.dropFirst()).") }
        }
        if project.isExact { lines.append("It is an exact model, written in TypeScript with Replicad. It stays in that language.") }
        if !parameters.isEmpty {
            lines.append("Parameters: " + parameters.map { "\($0.name) = \(overrides[$0.name] ?? $0.literal)\(overrides[$0.name] == nil ? "" : " (model text says \($0.literal))")" }
                .joined(separator: "; "))
        }
        return (lines + told(detail: detail, of: recorded).lines).joined(separator: "\n")
    }

    /// The texts of the model, up to what is sensible to send with each request, and the files that are only named there.
    /// The one it starts in comes first. Then come all of an assembly, and of anything else those that something shows.
    func told(detail: ModelDetail, of recorded: ScenePlain? = nil) -> (lines: [String], unread: Set<String>) {
        let files = recorded?.files ?? self.files, start = recorded?.start ?? project.start
        let source = files[start] ?? ""
        guard detail != .values else { return ([], []) }
        let others = files.keys.filter { $0 != start }.sorted()
        let shows = Set((recorded?.items ?? items).map(\.model))
        var lines = [others.isEmpty ? "<model>\n\(source)\n</model>" : "<file path=\"\(start)\">\n\(source)\n</file>"]
        if detail == .features, let list = featuresOf(source: source) { lines = ["<features>\n\(list)\n</features>"] }
        var room = 60_000 - source.utf8.count, unread: Set<String> = []
        for path in others {
            guard let text = files[path], project.isAssembly || shows.contains(path), text.utf8.count <= room else {
                unread.insert(path)
                continue
            }
            room -= text.utf8.count
            lines.append("<file path=\"\(path)\">\n\(text)\n</file>")
        }
        if !unread.isEmpty { lines.append("Files that are not shown here: \(unread.sorted().joined(separator: ", ")). Read one with read_model before you change it.") }
        return (lines, unread)
    }

    /// What was given to a thing as a whole, which no file says.
    private static func traits(of item: SceneItem) -> String {
        var said = ""
        if let finish = item.finish {
            let colour = finish.colour.reduce(0) { $0 << 8 | Int(($1 * 255).rounded()) }
            said += ", in #\(String(format: "%06lx", colour)) with metalness \(writtenNumber(number: finish.metalness)) and roughness \(writtenNumber(number: finish.roughness))"
        }
        if let place = item.place, place.count == 12 {
            said += ", with its own origin at (\([place[3], place[7], place[11]].map(writtenNumber).joined(separator: ", ")))"
            if [place[0], place[5], place[10]].contains(where: { abs($0 - 1) > 1e-9 }) { said += " and turned" }
        }
        return said
    }

    /// A file by the path the assistant gave it.
    func file(at path: String) -> (path: String, text: String)? {
        let path = modelPath(path: path) ?? path
        return files[path].map { (path, $0) }
    }

    func thing(called name: String) -> SceneItem? {
        items.first { title(of: $0).localizedCaseInsensitiveCompare(name) == .orderedSame }
    }

    func nothing(called name: String) -> String {
        "Nothing is called “\(name)”. There is: \(items.map(title).joined(separator: ", ")). Nothing was changed."
    }

    func noFile(at path: String) -> String {
        "There is no file \(path). The files are: \(files.keys.sorted().joined(separator: ", "))."
    }

    /// Files to add, replace and remove as one change. A single model becomes an assembly and stays as a file it can use.
    func assembled(from input: JSONValue) throws -> (files: [String: String], start: String) {
        var files = files
        let start = project.isAssembly ? project.start : "assembly.usda"
        if let assembly = input["assembly"]?.string, !assembly.isEmpty {
            files[start] = assembly
        } else if !project.isAssembly {
            throw AssemblyError.noAssembly
        }
        for file in input["files"]?.array ?? [] {
            let named = file["path"]?.string ?? ""
            guard let path = modelPath(path: named), let text = file["text"]?.string else { throw AssemblyError.badPath(named) }
            files[path] = text
        }
        for named in input["remove"]?.array?.compactMap(\.string) ?? [] {
            guard let path = file(at: named)?.path, path != start else { throw AssemblyError.cannotRemove(named) }
            files[path] = nil
        }
        // What an empty project began with.
        if files[Project.defaultEntry]?.allSatisfy(\.isWhitespace) == true { files[Project.defaultEntry] = nil }
        return (files, start)
    }

    /// The text of the part the person tapped.
    var selectedText: String? {
        guard let selection else { return nil }
        let bytes = Array(source.utf8)
        guard Int(selection.upperBound) <= bytes.count else { return nil }
        return String(bytes: bytes[Int(selection.lowerBound)..<Int(selection.upperBound)], encoding: .utf8)
    }
}

extension SceneFinish {
    /// Red, green and blue from 0 to 1.
    init(colour: Int, metalness: Double, roughness: Double) {
        self.init(colour: [16, 8, 0].map { Double(colour >> $0 & 0xFF) / 255 }, metalness: metalness, roughness: roughness)
    }

    /// From #rrggbb.
    static func colour(written text: String) -> [Double]? {
        guard text.count == 7, text.first == "#", let number = Int(text.dropFirst(), radix: 16), number >= 0 else { return nil }
        return SceneFinish(colour: number, metalness: 0, roughness: 0).colour
    }
}

extension SceneSide {
    /// What the assistant calls each side, and how that is said.
    static let words: [(side: SceneSide, word: String, phrase: String)] = [
        (.left, "left", "left of"), (.right, "right", "right of"), (.front, "front", "in front of"), (.behind, "behind", "behind"),
        (.top, "top", "on top of"),
    ]
}

/// Told to the assistant, not to the person.
nonisolated enum AssemblyError: LocalizedError {
    case noAssembly, badPath(String), cannotRemove(String)
    var errorDescription: String? {
        switch self {
        case .noAssembly: "The project is not an assembly yet, so `assembly` is needed: the USDA text that places the parts."
        case .badPath(let path): "“\(path)” cannot be a file here. Use letters, digits, - and _, with the ending .scad, .field, .ts or .usda, and give its text."
        case .cannotRemove(let path): "“\(path)” cannot be removed: it is not there, or the model starts in it."
        }
    }
}
