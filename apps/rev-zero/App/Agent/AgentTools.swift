import CryptoKit
import Foundation
import RevZeroCore

/// What a tool gives back to the model.
struct ToolResult {
    var text: String
    var image: Data?
    /// Where `image` was taken from.
    var sight: Vantage?
    /// What was measured for it, which its agent recalls in later turns.
    var measured: Measured?
    var failed = false
    /// Tests of the model have run, so how it stands may be another than before.
    var ranTests = false
    /// What came of it, for the person, when that is more than the tool was asked for.
    var told: (title: String, words: String)?

    /// How the step ends that it is the result of, in the words of the tool.
    func end(of tool: AgentTool) -> (words: String, how: StepEnd) {
        guard failed else { return (told?.title ?? tool.done, .done) }
        return tool == .askModel ? ("Asked the model and got no answer", .noAnswer(text)) : ("\(tool.progress) did not work", .failed(text))
    }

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
    case assignParts = "assign_parts"
    case findPart = "find_part"
    case lookUpLibrary = "look_up_library"
    case setParameters = "set_parameters"
    case readModel = "read_model"
    case measureModel = "measure_model"
    case checkClaims = "check_claims"
    case lookAtModel = "look_at_model"
    case tryModel = "try_model"
    case checkModel = "check_model"
    case askModel = "ask_model"
    case runChecks = "run_checks"
    case history
    case undo
    case show
    case setAppearance = "set_appearance"
    case setChoices = "set_choices"
    case setInstructions = "set_instructions"
    case writeReport = "write_report"
    case shareReport = "share_report"
    case lookUpPart = "look_up_part"
    /// This and the next only where a file has a circuit: see `offered`.
    case connectPins = "connect_pins"
    case bench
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
        case .assignParts: "Saying who makes the parts"
        case .editModel: "Changing the model"
        case .findPart: "Looking through the parts"
        case .lookUpLibrary: "Looking up how to make it"
        case .setParameters: "Adjusting sizes"
        case .readModel: "Reading the model"
        case .measureModel: "Measuring the model"
        case .checkClaims: "Checking what it says about the model"
        case .lookAtModel: "Looking at the model"
        case .tryModel: "Trying the model"
        case .checkModel: "Checking whether it holds up"
        case .askModel: "Working something out from the model"
        case .runChecks: "Running the checks"
        case .history: "Going through the history"
        case .undo: "Taking back a change"
        case .show: "Moving to another view"
        case .setAppearance: "Changing the appearance"
        case .setChoices: "Changing how it works"
        case .setInstructions: "Writing that down"
        case .writeReport: "Writing a report"
        case .shareReport: "Changing who can see the report"
        case .lookUpPart: "Looking up a part"
        case .connectPins: "Wiring it"
        case .bench: "Going to the bench"
        }
    }

    var summary: String {
        switch self {
        case .createProject: "Create an empty project and open it. Something new needs one before it is made."
        case .openProject: "Open a project from the list on the person's screen."
        case .renameProject: "Rename the open project."
        case .pinProject: "Pin a project, which keeps it at the top of the project list, or unpin it."
        case .writeModel: "Write the open project's whole OpenSCAD model and build it. Use it for a new model or a redesign; use edit_model for anything smaller. The result reports measurements, problems and parameters, with a picture."
        case .writeExactModel: "Write the open project's whole model as exact shapes, in TypeScript with Replicad, and build it. It replaces whatever single model the project had. Use edit_model for anything smaller. A second kernel, SolidGrad, can build the same text, for testing: only when the person asks for a kernel by name, make the first line `// @kernel solidgrad` or `// @kernel replicad`, in an assembly in the .ts file of each part. With edit_model that line changes the kernel of the open model. Otherwise leave it as it is, or out, and the app puts in what the person chose in the settings. The result is the same as for write_model."
        case .writeAssembly: "Write the open project as an OpenUSD assembly of several models, each in a file of its own, and build it. It turns a single model into an assembly, and later adds, replaces or removes whole files; anything not named stays as it is. Use edit_model for smaller changes. The result is the same as for write_model."
        case .editModel: "Change part of the open model by exact text replacement, then build it. Every `find` must occur exactly once in the current text of its file. Edits apply in order and all together, or not at all. The result is the same as for write_model."
        case .placeBeside: "Put another thing beside the open model, or beside anything else in the scene: a candlestick next to the dollhouse. The app builds it, measures both and works out a free place, so you need no coordinates, and the first model's files stay as they are. Give `file` and `text` for a new thing, written around its own origin; give `part` instead, with what it is `set` to, for one that find_part found, such as a screw, a bearing or a board; give `real_thing` instead for one the app has at its real size and weight, such as a phone to try in its case or on its stand; leave all of them out to move a thing that is there. Use write_assembly instead for the parts of one object. The result says where it stands, with a picture."
        case .changeThing: "Give a whole thing in the scene one colour or finish, another name, or take it away: the candlestick in brass. Its file is not changed. To colour only a part of a thing, change its text with edit_model."
        case .assignParts: "Say of parts of the open model who makes or sells them, how each is made, and what goes on an order: an order number, a link, how many come in a pack, a note. Say too which machines and suppliers the project has, which of them everything of one kind goes to, and what else has to be bought that no model shows, such as glue. It changes no shape, and the person does the same in the list of what to buy and make. Take names from find_part with needed. An empty text takes a word back."
        case .findPart: "Look in the library of parts that are bought or follow a standard: screws, nuts, washers, bearings, motors, profiles, boards, connectors, batteries and more. With `query` it gives the parts that answer, each with its name for the other tools, what can be chosen and where other things meet it. With `part` it gives all about that one under the choices in `set`: every size with its ends, its weight, its suppliers, and `usda`, the text that places it in an assembly, or what does not fit. With `needed` it gives the bill of materials of everything in the scene: what there is to buy and to make, the material and the boards to buy for it, and who each part goes to, which assign_parts changes. Its boards and servos are bodies without pins: for one that is wired, powered or programmed, use look_up_part. It changes nothing."
        case .lookUpLibrary: "Read how to use a module or function of the BOSL2 library, or find the ones that fit a word or two, such as “gear” or “threaded rod”. It works at once and changes nothing."
        case .setParameters: "Set values of the open model's existing parameters, exactly as if the person had moved the sliders. Prefer it whenever a parameter already covers the request."
        case .readModel: "Read the open model's current text, parameter values and build result, or one file: of an assembly, or of those that come with every project, such as workshop/hardware.ts, to see how to use them."
        case .measureModel: "Measure the open model as it is now: its size, how many separate objects it is, whether it stands, what it and each part weigh where they say what they are made of, how much material they take to make, and every fault the app finds. Name a part for the size and place of that part too. It is exact where a picture is not, and changes nothing."
        case .checkClaims: "Prove what you are about to say about the open model, or find where it is false: that a bolt, a shaft or a phone fits, that nothing stands in the way of a movement, that a wall round a hole is solid, that a hinge, a lid or a wheel has its play and is not joined to what holds it, that everything stays within a printer's size, that a door or a drawer never collides on its whole way, that parts can be put together, that a tool gets to where it has to cut, that no wall is too thin, that it prints without support. Use it before you tell the person that something fits or holds; a picture or a measurement cannot show it. Each claim is about the material in one simple region, about the gap between two parts as they stand, about a motion, or about how it is made. The answer is proved, not true with a place where it is false, or not decided, which is no pass. It changes nothing. A round hole made of flat pieces is a little narrower than its size, so claim a part with the play it needs, such as 19.8 for a shaft in a bore of 20."
        case .lookAtModel: "See the open model from another side, close up on one part, or cut open. Use it for what the picture you already have cannot show: a hidden side, a small feature, a wall or hollow inside. Every picture has a number. To go on from one, give its number in `like` and only what is to change: turn, come closer, or move the cut."
        case .tryModel: Self.trySummary
        case .checkModel: Self.checkSummary
        case .askModel: Self.askSummary
        case .runChecks: Self.runChecksSummary
        case .history: "The steps of the open model and its ideas. An idea is a copy under a name of its own, in which you change what you like while the model it was started from stays as it is. Start one for each when the person wants several versions to compare or wants to try something, and otherwise change the model itself. What you do next lands in the idea you are in, which is also what the person sees, so say in your answer which one that is. Use an idea or put one away only when the person chose. `list` says what there is and changes nothing. To take back the last change, list the steps and go back to the one before it."
        case .undo: "Take back the last change to the model that you made yourself. It is refused when somebody has changed the same since."
        case .show: "Take the person to a view: the model, its parameters, its parts, the conversation, the room (augmented reality), the list of their projects, the app's settings, the settings of the open project, its reports, the bench, where a circuit meets the board on their desk, or compare: the main model and every open idea side by side, where the person can keep one. With `pull` it also turns physics on in the view of the model and pulls a part there for them, as they would with a finger, and says what moved: “pull the index flexor with 5 newtons”. Use try_model instead when only you need the numbers."
        case .setAppearance: "Make the app light, dark, or follow the phone."
        case .setChoices: "Change how the app works, only when the person asks for it: the kernel new models are made with, what models are designed for (in the open project, or in every new one when none is open), the model that answers from their next request on and how hard it thinks (in the open project, or in every project when none is open), and whether the viewer draws lines on the model's edges and a grid under it."
        case .setInstructions: "Write down what the person wants you to keep in mind from now on, only when they ask you to remember something or to always do it. It replaces the instructions for that place, which you have been given if there are any, so repeat what should stay. An empty text clears them."
        case .writeReport: "Write findings down as a report that stays in the project: a page with pictures that the person can go through, and a PDF to keep, print or hand to a shop. Use it when they ask for a report, a summary to keep, instructions for making something, or drawings and data for somebody else. Measure and look first, so that every number in it is one you were told, with its unit, and say what was not checked. The app takes the pictures from the model as it is now, makes the files, lays the pages out and never cuts a line, a table row or a picture. In your answer name the report as a link, [its title](#report/its-name), which opens it."
        case .shareReport: "Let anyone who has the link see a report as it is now, or take the link back for good. A report is private until then. Only when the person asks for a link or wants others to see it, never by yourself. The result has the link; give it to them as it is."
        case .lookUpPart: Self.lookUpPartSummary
        case .connectPins: Self.connectPinsSummary
        case .bench: Self.benchSummary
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
                "path": ["type": "string", "description": "Such as post.scad, core.field or shared/sizes.scad: letters, digits, - and _, ending in .scad, .field, .ts, .tsx or .usda."],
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
                "file": ["type": "string", "description": "For a new thing: the path of its model, such as candlestick.scad, ending in .scad, .field, .ts, .tsx or .usda. The file of a thing that is there makes another one like it."],
                "text": ["type": "string", "description": "The complete text of a new file."],
                "real_thing": ["type": "string", "enum": .array(RealThing.all.map { .string($0.id) }), "description": .string("A real thing the app has, instead of a file and a text. Take it rather than draw one: \(RealThing.brief).")],
                "part": ["type": "string", "description": "A part from the library or one of the project's own, as find_part names it, such as rev0/iso-4762, instead of a file and a text."],
                "set": ["type": "object", "description": "With part: what it is set to, by the names that find_part gives, such as {\"thread\": \"M4\", \"length\": 16}. What is left out is as the part has it. A value that the part does not come in is refused, and nothing is placed."],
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
                "values": ["type": "array", "items": object(["name": ["type": "string"], "value": ["type": "string"]], required: ["name", "value"]), "description": "Parameters of this thing alone, as set_parameters takes them. Others that show the same file keep theirs."],
                "take_away": ["type": "boolean", "description": "Take it out of the scene. Its file stays in the project."],
            ], required: [])
        case .assignParts:
            let text: JSONValue = ["type": "string"], ways: JSONValue = ["type": "array", "items": ["type": "string", "enum": .array(PartWay.all.map { .string(partWayWord(way: $0)) })]]
            let to: JSONValue = ["type": "string", "description": "The name of a machine or supplier of the project, or “nobody”. Left empty, it goes where its kind usually goes."]
            let url: JSONValue = ["type": "string", "description": "Begins with https://"]
            return object([
                "parts": ["type": "array", "items": object([
                    "names": ["type": "array", "items": text, "description": "From pieces in the list, or the name of a part, such as Rafter, for every copy of it."],
                    "about": ["type": "string", "description": "In place of names: what the list has as about, for a material, for the order of a part from the library, or to remove what is said about nothing."],
                    "made": ["type": "string", "enum": .array(PartWay.all.map { .string(partWayWord(way: $0)) } + ["as-stated"]), "description": "as-stated takes it back, and the model or the project says it again."], "to": to, "note": text, "sku": text, "url": url,
                    "pack": ["type": "integer", "minimum": 1, "description": "How many are sold together."],
                    "remove": ["type": "boolean", "description": "Take back all that is said of it. Alone, without other words."],
                ], required: [])],
                "makers": ["type": "array", "items": object([
                    "name": text, "kind": ["type": "string", "enum": ["machine", "supplier"]], "does": ways,
                    "usual_for": ["type": "array", "items": text, "description": "The ways whose parts go here unless a part says otherwise. It replaces those that it had."],
                    "url": url, "new_name": text, "remove": ["type": "boolean"],
                ], required: ["name"]), "description": "Machines and suppliers. Each needs a kind and what it does before a part can go there."],
                "purchases": ["type": "array", "items": object([
                    "name": text, "count": ["type": "integer", "minimum": 1], "unit": text, "to": to, "note": text, "sku": text, "url": url, "new_name": text, "remove": ["type": "boolean"],
                ], required: ["name"]), "description": "What has to be bought and is in no model."],
            ], required: [])
        case .findPart:
            return object([
                "query": ["type": "string", "description": "What is wanted, in words of the trade, with its size: M3 socket head screw, 608 bearing, NEMA 17 motor. Not how the person said it."],
                "category": ["type": "string", "description": "With query: only this kind, such as fasteners or fasteners/screws."],
                "standard": ["type": "string", "description": "With query: only parts of this standard, such as ISO 4762."],
                "limit": ["type": "integer", "minimum": 1, "maximum": 10, "description": "With query: how many at most. 5 when left out."],
                "part": ["type": "string", "description": "In place of query: one part by its name, such as rev0/iso-4762."],
                "set": ["type": "object", "description": "With part: choices and values by their names, such as {\"thread\": \"M4\", \"length\": 16}."],
                "follows": ["type": "object", "description": "With part, for the text of an assembly: a formula for each value that goes with other sizes, such as {\"length\": \"plate + 8\"}. Its names are values of the prims that the part will stand in."],
                "name": ["type": "string", "description": "With part: what the prim is to be called in that text, in letters, digits and _."],
                "needed": ["type": "boolean", "description": "In place of all others: the list of what to buy and to make."],
            ], required: [])
        case .lookUpLibrary:
            return object(["query": ["type": "string", "description": "An exact name, such as screw_hole, for its arguments, or one or two words to search for."]], required: ["query"])
        case .setParameters:
            let value = object([
                "name": ["type": "string"],
                "value": ["type": "string", "description": "An OpenSCAD literal: 12.5, true, [10, 20, 5] or \"text\" with its quotes. A number may have a unit, such as 2.5 cm or 1/4 in."],
            ], required: ["name", "value"])
            return object(["values": ["type": "array", "items": value]], required: ["values"])
        case .lookAtModel:
            let views = JSONValue.array(ViewDirection.allCases.map { .string($0.rawValue) })
            return object([
                "from": ["type": "string", "enum": views, "description": "The inside views cut the model, or the part, through its middle and take the near half away. Cut material shows in orange. Leave out for the corner, or to stay where the picture in `like` was taken from."],
                "like": ["type": "integer", "description": "The number of an earlier picture to start from. Its place, its cut and what is in focus stay, and the model is as it is now."],
                "turn": ["type": "array", "items": ["type": "number"], "description": "Degrees to go round the model from there: to the right, then up. [180, 0] is the other side."],
                "closer": ["type": "number", "description": "2 comes twice as close, 0.5 goes twice as far away."],
                "part": ["type": "string", "description": "A part's name from the last result, or a thing in the scene, for a close-up with everything else faded. Leave out for the whole model."],
                "at": ["type": "array", "items": ["type": "number"], "description": "A point to look at, as X, Y and Z in millimetres. Leave out for the middle."],
                "width": ["type": "number", "description": "How many millimetres the picture covers. Leave out to fit."],
                "cut": object([
                    "across": ["type": "string", "enum": ["x", "y", "z", "none"], "description": "The axis that the cut is across. The half towards you is taken away. none closes it."],
                    "at": ["type": "number", "description": "Where on that axis, in millimetres. Leave out for the middle."],
                ], required: ["across"]),
                "expecting": ["type": "string", "description": "What this picture shows if the model is right."],
            ], required: ["expecting"])
        case .tryModel: return Self.tryInput
        case .lookUpPart: return Self.lookUpPartInput
        case .connectPins: return Self.connectPinsInput
        case .bench: return Self.benchInput
        case .checkModel: return Self.checkInput
        case .askModel: return Self.askInput
        case .runChecks: return Self.runChecksInput
        case .show:
            let views = JSONValue.array(destinations().map { .string(destinationWord(to: $0)) })
            return object([
                "view": ["type": "string", "enum": views],
                "part": ["type": "string", "description": "With the view of the model: a part from the list of parts, to show it alone and as large as fits. Leave out for the whole model."],
                "pull": Self.pullInput,
            ], required: ["view"])
        case .setAppearance:
            let choices = JSONValue.array(Appearance.allCases.map { .string($0.rawValue) })
            return object(["appearance": ["type": "string", "enum": choices]], required: ["appearance"])
        case .setChoices:
            return object([
                "kernel": ["type": "string", "enum": .array(Kernel.allCases.map { .string($0.rawValue) })],
                "exact_kernel": ["type": "string", "enum": .array(Maker.all.map { .string($0.word) }), "description": "Which kernel builds new models of exact shapes from now on. For one model only, name the kernel in its first line instead."],
                "design": ["type": "string", "enum": .array(DesignGoal.allCases.map { .string($0.rawValue) }), "description": "What models are designed for: like the real product, for a 3D printer that lays plastic, for one that hardens resin, cut and bent from sheet metal, cut from a block by a CNC machine, or sawn from timber that shops sell."],
                "part": ["type": "string", "description": "With made: a part from the list of parts."],
                "made": ["type": "string", "enum": .array(PartWay.all.map { .string(partWayWord(way: $0)) } + ["as-stated"]), "description": "How the person wants that part made, when that is not how the project is designed. It holds over what the model says. as-stated takes it back. For your own design, write it in the model instead."],
                "model": ["type": "string", "description": "The model's name, such as GPT-6.2 Sol, or Auto, which picks a model for each request. Only when the person asks for it, with said and quote."],
                "said": TeamTool.said("Only with model: "), "quote": TeamTool.quote("Only with model: "),
                "effort": ["type": "string", "enum": .array(Effort.allCases.map { .string($0.rawValue) })],
                "lines": ["type": "boolean", "description": "Lines on the edges of the model."],
                "debugging": ["type": "boolean", "description": "Offer a debug zip of each project in its settings, and the page Speed in the app's settings, which times the app. It is a feature flag."],
                "github": ["type": "boolean", "description": "Offer a page in the settings to connect GitHub, open models from repositories and send changes back. It is a feature flag."],
                "grid": ["type": "boolean", "description": "The grid under the model."],
            ], required: [])
        case .setInstructions:
            return object([
                "place": ["type": "string", "enum": ["project", "everywhere"], "description": "Only the open project, or every project."],
                "text": ["type": "string", "description": "All of the instructions, in the person's words."],
            ], required: ["place", "text"])
        case .writeReport:
            let views = JSONValue.array(ViewDirection.allCases.map { .string($0.rawValue) })
            let picture = object([
                "name": ["type": "string", "description": "Such as front or lid-inside: letters, digits and -. In the words it stands as name.jpg."],
                "from": ["type": "string", "enum": views],
                "part": ["type": "string", "description": "A part's name, for a close-up with everything else faded. Leave out for the whole model."],
                "caption": ["type": "string", "description": "One short sentence on what it shows."],
            ], required: ["name", "from", "caption"])
            return object([
                "title": ["type": "string", "description": "A short title in sentence case, in the person's language."],
                "words": ["type": "string", "description": "The report in Markdown without its title: headings with ##, short paragraphs, lists, and tables for sizes, materials and results. Formulas stand in LaTeX, in \\( and \\) among words or in \\[ and \\] on a line of their own. Begin with what matters most. A picture stands on a line of its own as ![caption](name.jpg), next to what it shows. One that you leave out here goes to the end."],
                "pictures": ["type": "array", "items": picture, "maxItems": .number(Double(AppModel.mostReportPictures))],
                "files": ["type": "array", "items": ["type": "string", "enum": .array(ExportFormat.named.keys.sorted().map { .string($0) })], "description": "The model as files to hand over: step for machining when the model is exact, 3mf or stl for printing."],
                "report": ["type": "string", "description": "The name of a report that is there, to write it again. Leave out for a new one."],
            ], required: ["title", "words", "pictures"])
        case .shareReport:
            return object([
                "report": ["type": "string", "description": "The report's name."],
                "shared": ["type": "boolean", "description": "true for a link that anyone can open, false to take it back."],
            ], required: ["report", "shared"])
        case .readModel:
            return object(["file": ["type": "string", "description": "The path of one file, for its text alone."]], required: [])
        case .history:
            return object([
                "do": ["type": "string", "enum": .array(HistoryDeed.allCases.map { .string($0.rawValue) }), "description": "go_back makes the model what it was at a step. use_idea takes an idea into what it was started from."],
                "step": ["type": "integer", "description": "The number of a step in the list. Needed for go_back; with start_idea, the step to start from instead of now."],
                "name": ["type": "string", "description": "For start_idea: what to call it, in a few words and sentence case."],
                "idea": ["type": "string", "description": "For go_to_idea, use_idea and put_away: its name. The model itself is called Main."],
            ], required: ["do"])
        case .measureModel:
            return object([
                "part": ["type": "string", "description": "The name of one part. Leave out for the whole model."],
                "second_kernel": ["type": "boolean", "description": "Also build an exact model with the other kernel, and compare the volume of every part. It can take a minute, so only when the person wants to be sure of the numbers or a volume looks wrong."],
            ], required: [])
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
                    "material": ["type": "string", "enum": ["none", "full", "all_within", "apart", "volume", "true_shape"], "description": "none: there is no material in the region, so something of that shape fits. full: the region is material all through. all_within: the whole model is within the region. Touching is allowed. apart: two parts keep a gap everywhere, so they do not touch or run into each other; give parts and gap, and no shape. volume: the material of the whole model comes to between least and most; give those two, and no shape. true_shape: the triangles that are shown, exported and printed are nowhere farther than off from the exact shape, so no wall, hole or gap is lost or made up; for models in .field files as their sliders are now. Give off and no shape; for a model with very fine detail also give from and to, for one box of it."],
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
                    "off": ["type": "string", "description": "For true_shape: the farthest it may be off in millimetres, such as 0.2 for a printed part."],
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

/// What is said to an agent that may make no versions beside the model (D267).
nonisolated let variantsAreOff = "Variants are off here, so make no version beside the model. When the person asks for several versions, say that they can turn on Variants in the settings of the project."

extension AgentTool {
    /// Whether it only looks at a model, so that it can look at somebody else's.
    var isLook: Bool { self == .readModel || self == .measureModel || self == .lookAtModel }

    /// As it is sent where the person has variants on or off. One that starts threads can look at the variants they make,
    /// also at those from before they were turned off.
    func definition(variants: Bool, among: Bool = false) -> JSONValue {
        if self == .history, !variants { return withoutVariants }
        guard among, isLook, case .object(var whole) = definition, case .object(var schema)? = whole["input_schema"], case .object(var properties)? = schema["properties"] else { return definition }
        properties["variant"] = ["type": "integer", "description": "The number of a thread with a variant of its own, to see that one. Leave out for the model you work on."]
        schema["properties"] = .object(properties)
        whole["input_schema"] = .object(schema)
        return .object(whole)
    }

    /// The history of a model, whose ideas can be used and left, but none can be started.
    private var withoutVariants: JSONValue {
        guard case .object(var whole) = definition, case .object(var schema)? = whole["input_schema"], case .object(var properties)? = schema["properties"], case .object(var deed)? = properties["do"] else { return definition }
        deed["enum"] = .array(HistoryDeed.allCases.filter { $0 != .startIdea }.map { .string($0.rawValue) })
        properties["do"] = .object(deed)
        properties["name"] = nil
        properties["step"] = ["type": "integer", "description": "The number of a step in the list. Needed for go_back."]
        schema["properties"] = .object(properties)
        whole["input_schema"] = .object(schema)
        whole["description"] = .string("The steps of the open model and its ideas. An idea is a copy under a name of its own, beside the model it was started from. \(variantsAreOff) What you do lands in the idea you are in, which is also what the person sees, so say in your answer which one that is. Use an idea or put one away only when the person chose. `list` says what there is and changes nothing. To take back the last change, list the steps and go back to the one before it.")
        return .object(whole)
    }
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
        case .untested: "The model kept changing while this was tried, so nothing was changed. Try it again."
        case .worse(_, let why):
            why.map { "It does not build with this, so the model stayed as it was: \($0)" } ?? "Nothing solid is left with this, so the model stayed as it was."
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
                await begin(&work, in: session)
                return ToolResult(text: "Created and opened, with the name “\(document.project.name)”. The model is empty.")
            }
            do {
                try await create(named: input["name"]?.string ?? "Untitled", in: session)
            } catch {
                return .failure(message(for: error))
            }
            await begin(&work, in: session)
            return ToolResult(text: "Created and opened. The model is empty.")
        case .openProject:
            guard let id = input["id"]?.string.flatMap(UUID.init(uuidString:)), let project = projects.first(where: { $0.id == id })
            else { return .failure("No project has that id.") }
            guard !project.isPaused else { return .failure("The person put “\(project.name)” on hold. Only they can let it go on, in its settings.") }
            let early = await session.leavesEarlyProject()
            do { try await open(project, in: session) } catch { return .failure(message(for: error)) }
            if let early, early.id != project.id {
                session.bring(early.chat)
                await delete(early)
            }
            guard let document = session.document else { return .failure("The project did not open.") }
            work = TurnWork(base: 0, isBrief: work.isBrief, seen: work.seen == nil ? nil : [:], author: work.author, isPutDown: work.isPutDown, isAlone: work.isAlone)
            guard let page = await page(for: &work, of: document) else { return .failure("The project did not open.") }
            return await report(on: page, work: &work, withSource: true)
        case .pinProject:
            guard let isPinned = input["pinned"]?.bool else { return .failure("Say whether it is pinned.") }
            let id = input["id"]?.string.flatMap(UUID.init(uuidString:)) ?? session.document?.id
            guard let project = projects.first(where: { $0.id == id }) else { return .failure("No project has that id.") }
            await pin(project, isPinned)
            return ToolResult(text: "“\(project.name)” is \(isPinned ? "pinned" : "not pinned").")
        case .show:
            guard let destination = input["view"]?.string.flatMap(Destination.init(word:)) else { return .failure("Unknown view.") }
            // The screen is the person's own while they are elsewhere.
            guard session === agent else { return .failure("The person is in another part of the app, so nothing was shown. Go on without it.") }
            switch await move(to: destination) {
            case .noRoom: return .failure("This \(ThisDevice.name) cannot show a model in the room. An iPhone or an iPad can.")
            case .nothingToCompare: return .failure("There is nothing to compare: no idea is open beside the main model.")
            case .noProject: return .failure("Open or create a project first.")
            case .noCircuit: return .failure("There is no circuit in this project.")
            case nil: break
            }
            if destination == .model, let document {
                await document.settled()
                let part = input["part"]?.string ?? ""
                if let pull = input["pull"], pull != .null { return await pullPart(pull, of: document, work: work) }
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
            var refused: ToolResult?, switched = ""
            if let named = input["model"]?.string, !named.isEmpty {
                if session.document != nil {
                    // As `switch_model` of the same agent, which needs the person's own words.
                    let member = session.team.flatMap { team in team.member(work.author?.number ?? 0) }
                    let result = switchModel(input, by: member, for: member?.role == .thread ? member : nil, in: session)
                    if result.failed { refused = result } else { switched = result.text }
                } else if named.lowercased() == "auto" {
                    choose(nil, for: nil)
                } else {
                    let all = models.models + deviceModels(chosen: models.choice(content.pack, in: nil))
                    guard let model = all.first(where: { $0.name.localizedCaseInsensitiveContains(named) }) else {
                        return .failure("There is no such model. There are: \(all.map(\.name).joined(separator: ", ")).")
                    }
                    let reason = ModelCatalog.isOnDevice(model.id) ? models.trouble(with: model.id, content.pack) : content.pack.pause(of: model.id)?.reason
                    if let reason { return .failure("\(model.name) cannot answer now. \(reason)") }
                    choose(model.id, for: nil)
                }
            }
            if let choice = input["kernel"]?.string.flatMap(Kernel.init(rawValue:)) { kernel = choice }
            if let choice = input["exact_kernel"]?.string.flatMap(Maker.init(word:)) { exactMaker = choice }
            if let choice = input["design"]?.string.flatMap(DesignGoal.init(rawValue:)) {
                if let id = session.document?.id { choose(choice, for: id) } else { usualDesign = choice }
            }
            var rules = ""
            if let word = input["made"]?.string {
                guard let document = session.document else { return .failure("No project is open. Create or open one first.") }
                let way = partWayNamed(word: word)
                guard let page = await page(for: &work, of: document) else { return .failure(AgentTool.stopped) }
                guard !work.isOnlyReading else { return .failure("Your variant is not started, and this would change the main model. Say how the part is made with assign_parts.") }
                // In the version that it works in, which need not be the one on the screen.
                let now = await page.read()
                let lines = await page.bill(now, designedFor: rule(of: now.project))?.entries ?? []
                // It may say the number too, as in "Bolt × 8".
                let part = input["part"]?.string?.split(separator: " × ").first.map(String.init) ?? ""
                let asked = part.isEmpty ? lines.count == 1 ? lines : [] : lines.filter { $0.title.localizedCaseInsensitiveCompare(part) == .orderedSame }
                guard !part.isEmpty || !asked.isEmpty else { return .failure("Name one of the parts: \(lines.map(\.title).joined(separator: ", ")).") }
                let names = asked.isEmpty ? [part] : asked.flatMap(\.pieces)
                switch await saying([BomEdit(of: .pieces(names: names), word: "way", value: way.map { partWayWord(way: $0) })], on: page, now, work: &work) {
                case .success: break
                case .failure(let why): return .failure(why.words)
                }
                if let goal = way?.goal, goal != design(in: document), let said = content.pack.designs?[goal.rawValue]?.rules { rules = "\nFor that part alone these rules count now:\n\(said)" }
            }
            let model = models.inUse(content.pack, in: session.document?.about)
            defer { if session.document == nil { session.beginWithDefaults() } }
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
            let done = "New models: \(kernel.title). New models of exact shapes are built by \(exactMaker.title). \(designBrief(in: session, picked: await pickedNow(in: session, work: &work))) The next request goes to \(answers) with \(models.effort(in: content.pack, for: model, of: session.document?.project).rawValue) effort. Lines are \(showsLines ? "on" : "off") and the grid is \(showsGrid ? "on" : "off").\(rules)"
            // The rest was done all the same, so the agent hears both.
            if let refused { return .failure("\(refused.text)\nEverything else was done. \(done)") }
            return ToolResult(text: [switched, done].filter { !$0.isEmpty }.joined(separator: "\n"))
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
        case .lookUpPart:
            let found = await partReference(for: input["query"]?.string ?? "")
            return ToolResult(text: [found, session.circuitGuide(for: &work)].compactMap(\.self).joined(separator: "\n\n"))
        case .writeFeatures: return await writeFeatures(input, work: &work, in: session)
        default: break
        }

        if session.document == nil { await session.placed() }
        guard let document = session.document else { return .failure("No project is open. Create or open one first.") }
        // Before anything that waits for the model, because "stop" waits for nothing.
        if tool == .bench { return await useBench(input, of: document, work: work, in: session) }
        let (former, began) = (work.view, work.base)
        guard let page = await page(for: &work, of: document) else { return .failure("The project was closed.") }
        let now = await page.read()
        work.recalls(now)
        // It was made after the assistant was told that there is none. An empty model has nothing to overlook.
        if began == 0, now.isEmpty { work.saw(now) }
        await noteTests(&work, of: now, on: page)
        if !former.isEmpty, former != work.view {
            return await refused("the idea that you worked in was used or put away. From here on you work in “\(now.idea ?? "Main")”", on: page, work: &work)
        }
        switch tool {
        case .renameProject:
            rename(document, to: input["name"]?.string ?? "")
            return ToolResult(text: "The project is now called \(document.project.name).")
        case .readModel:
            guard let named = input["file"]?.string, !named.isEmpty else { return await report(on: page, work: &work, withSource: true) }
            if let draft = work.draft?.over(now)?.file(at: named), draft.text != now.file(at: named)?.text {
                return ToolResult(text: "This is your draft, which the model does not have yet, because it does not build.\n<file path=\"\(draft.path)\">\n\(draft.text)\n</file>")
            }
            guard let file = now.file(at: named) else {
                guard let text = libraryFile(path: named) else { return .failure(now.noFile(at: named)) }
                return ToolResult(text: "This file comes with every project. Import from it; it needs no change.\n<file path=\"\(named)\">\n\(text)\n</file>")
            }
            work.seen?[file.path] = now.versions[file.path]
            work.texts?[file.path] = file.text
            work.unread.remove(file.path)
            // The rest of the model was not read again, so this does not make an older view of it current.
            return ToolResult(text: "<file path=\"\(file.path)\">\n\(file.text)\n</file>")
        case .measureModel:
            guard !now.isEmpty else { return .failure("There is nothing to measure yet.") }
            let part: InspectedPart?
            switch await inspected(input["part"]?.string, of: now, on: page) {
            case .success(let found): part = found
            case .failure(let refusal): return .failure(refusal.words)
            }
            var result = await report(on: page, work: &work, withSource: false)
            if let weighing = await page.weigh(now, for: ways(in: now)) { result.text += "\n\(weighing.report)" }
            if input["second_kernel"]?.bool == true { result.text += "\n\(await twiceMade(now, on: page))" }
            if let part {
                let size = zip(part.min, part.max).map { writtenNumber(number: $1 - $0) }.joined(separator: " × ")
                let words = "\nThe part \(part.name) is \(size) mm, with its lowest corner at (\(part.min.map(writtenNumber).joined(separator: ", ")))."
                result.text += words
                result.measured?.text += words
            }
            return result
        case .lookAtModel:
            switch await steering(input, of: now, on: page) {
            case .success(let steering):
                return await look(at: page, steering, asked: input, for: work.author, expecting: input["expecting"]?.string ?? "")
                    ?? .failure("There is nothing to look at yet.")
            case .failure(let refusal): return .failure(refusal.words)
            }
        case .checkClaims: return await checkClaims(input, on: page)
        case .placeBeside: return await place(input, in: document, on: page, now, work: &work)
        case .findPart: return await findPart(input, on: page, now)
        case .changeThing: return await changeThing(input, on: page, now, work: &work)
        case .assignParts: return await assignParts(input, on: page, now, work: &work)
        case .history: return await goThroughHistory(input, in: document, now, work: &work)
        case .undo: return await takeBack(in: document, on: page, work: &work)
        case .tryModel: return await tryModel(input, on: page, work: work)
        case .checkModel: return await checkModel(input, on: page, work: &work)
        case .askModel: return await askModel(input, on: page, now)
        case .runChecks: return await runChecks(input, of: now, on: page, work: work)
        case .writeReport: return await writeReport(input, in: document, on: page, now, work: work)
        case .shareReport: return await shareReport(input, in: document)
        default: break
        }

        // From here on the tool changes the model, so it must have seen the newest one. Among several agents it must have
        // seen the newest of what it writes, so that two of them can work on different parts at the same time.
        guard !work.isStopped else { return .failure(AgentTool.stopped) }
        guard work.seen != nil || editIsCurrent(base: work.base, current: now.revision) else {
            return await refused("the person changed the model while you were working", on: page, work: &work)
        }
        let change: SceneChange?
        var (reads, unknown): ([SceneThing], [String]) = ([], [])
        /// Where a wire went, or was.
        var said: String?
        if tool == .setParameters {
            var values: [String: String] = [:]
            for value in input["values"]?.array ?? [] {
                guard let name = value["name"]?.string, let given = value["value"]?.string ?? value["value"]?.number.map(writtenNumber) else { continue }
                values[name] = given
                guard let parameter = document.parameters.first(where: { $0.name == name }) else { continue }
                switch valueTold(parameter: parameter, text: given) {
                case .taken(let literal): values[name] = literal
                case .slipped(let reason): return .failure("Nothing was changed. \(name): \(reason)")
                }
            }
            // A value that nobody has set was read from the files, with what it may be.
            let sources = Set(now.parameters.filter { values[$0.name] != nil && now.project.overrides[$0.name] == nil }.flatMap(\.readFrom))
            if let seen = work.seen, !now.takes((Array(values.keys) + now.variants).map { "=\($0)" } + sources, seen: seen) {
                return await refused("the person or another agent changed one of these values, or a choice or a file that they go by, after you read it", on: page, work: &work)
            }
            var overrides = now.project.overrides
            for (name, literal) in values.sorted(by: { $0.key < $1.key }) {
                if let parameter = now.parameters.first(where: { $0.name == name }) {
                    overrides[name] = literal == parameter.literal ? nil : literal
                } else {
                    unknown.append(name)
                }
            }
            change = now.change(overrides: overrides)
            // Another choice can give the same name another value, or none, so what is set goes by all of them.
            reads = now.variants.map { .value(name: $0) } + sources.map { .file(path: $0) }
        } else {
            let next: (files: [String: String], start: String)
            // What did not build is not in the model, and a correction of it is about that text.
            let model = tool == .editModel || tool == .connectPins ? work.draft?.over(now) ?? now : now
            if tool == .connectPins {
                let wire = await wired(model.files, from: model.project.start, input)
                guard let text = wire.text else { return .failure(wire.said) }
                said = wire.said
                next = (model.files.merging([model.project.start: text]) { $1 }, model.project.start)
            } else {
                switch rewritten(model, by: tool, input) {
                case .success(let files): next = files
                case .failure(let refusal): return .failure(refusal.words)
                }
            }
            if let seen = work.seen, !now.takes(next.files, seen: seen) {
                return await refused("the person or another agent changed what this writes after you read it", on: page, work: &work)
            }
            if let path = now.changed(by: next.files).first(where: work.unread.contains) {
                return .failure("You have not read \(path) as it is now. Read it with read_model first. Nothing was changed.")
            }
            change = now.change(files: next.files, start: next.start)
        }
        if let change, let refusal = await write(change, reads: reads, after: now, on: page, work: &work) { return refusal }
        guard unknown.isEmpty else {
            var result = await report(on: page, work: &work, withSource: false)
            result.text = "There is no parameter named \(unknown.joined(separator: ", ")).\n" + result.text
            result.failed = true
            return result
        }
        if tool != .setParameters, let expect = input["expect"] {
            work.expectation = Expectation(size: expect["size"]?.array?.compactMap(\.number) ?? [], bodies: expect["bodies"]?.number.flatMap { UInt32(exactly: $0) })
            work.look = expect["look"]?.string ?? ""
        }
        var result = await report(on: page, work: &work, withSource: false)
        if let said { result.text = "\(said)\n\(result.text)" }
        // Whether a wire is right is said by the rules and not by a picture.
        guard !result.failed, tool != .connectPins else { return result }
        if let before = now.build?.instances, before == page.now.build?.instances {
            result.text += "\nNothing visible changed: every shape, place and colour is the same as before."
        } else if tool != .setParameters, !work.isBrief, let seen = await look(at: page, for: work.author, expecting: work.look) {
            // Sent along at once: asking for it would cost another round.
            result.text += "\n\n" + seen.text
            (result.image, result.sight) = (seen.image, seen.sight)
        }
        return result
    }

    /// The page that an agent works on, or `nil` when the project was closed. When the work in its view has ended it is the
    /// page of the one in which that goes on, and the agent has seen nothing of it.
    func page(for work: inout TurnWork, of document: ModelDocument) async -> ModelPage? {
        guard let page = await document.page(in: work.view.isEmpty ? document.view : work.view) else { return nil }
        work.moves(to: page.view)
        // One that was stopped has nothing to change any more.
        if let author = work.author, author.number != 0, !work.isStopped { document.seat(author.number, named: author.name, in: work.isOnlyReading ? nil : page.view) }
        return page
    }

    /// It has just made or opened a project, and knows all of it.
    func begin(_ work: inout TurnWork, in session: AgentSession) async {
        work.view = ""
        guard let document = session.document, let page = await page(for: &work, of: document) else { return }
        work.saw(await page.read())
    }

    /// Let a change land that was worked out from `now`. What comes back is why it did not.
    func write(
        _ change: SceneChange, reads: [SceneThing] = [], after now: ModelPage.Reading, on page: ModelPage, work: inout TurnWork
    ) async -> ToolResult? {
        // The first file to name a part brings it. What was written stays apart from that, for the draft and for what takes it back.
        var (whole, reads) = (change, reads)
        switch await page.withParts(change, after: now) {
        case .change(let joined, let read): (whole, reads) = (joined, reads + read)
        case .refused(let refusal):
            let why = "\(refusal.told). Nothing was changed. Search with find_part for a part that there is."
            if !change.files.isEmpty { work.keep(ModelDraft(change, over: now, why: why)) }
            return .failure(why)
        case nil: break
        }
        let answer = await page.write(whole, at: now.version, reads: reads, by: work.author, while: { [work] in !work.isStopped })
        if answer == nil, work.isStopped { return .failure(AgentTool.stopped) }
        if case .outOfDate = answer { return await refused("the model was changed at this moment", on: page, work: &work) }
        if case .worse = answer, let why = answer.refusal {
            guard !change.files.isEmpty else { return .failure(why) }
            work.keep(ModelDraft(change, over: now, why: why))
            guard !work.isBrief else { return .failure(why) }
            return .failure(why + "\nWhat you wrote is kept as a draft that only you have. Correct it with edit_model, which goes on from the draft, or write the model anew.")
        }
        if let why = answer.refusal { return .failure(why) }
        if !change.files.isEmpty { work.dropDraft() }
        work.landed(answer, change, on: now.version, of: page, undoneBy: now.inverse(of: change))
        if case .landed(_, let version, _) = answer { work.expectedAt = page.revision(of: version) }
        return nil
    }

    /// The assistant says what it means to be true, and the core proves or refuses it (D490 to D497). The person reads what was
    /// looked at beside the assistant's own words for it.
    private func checkClaims(_ input: JSONValue, on page: ModelPage) async -> ToolResult {
        switch claimsAsked(input: input.text) {
        case .unclear(let reason): return .failure(reason)
        case .asked(let claims, let everywhere):
            let now = await page.built()
            guard !now.isEmpty else { return .failure("There is no model to check yet.") }
            guard now.failure == nil else { return .failure("The model does not build, so nothing can be said about it.") }
            do {
                let told = claimsTold(checked: try await page.check(now, claims, everywhere: everywhere))
                return ToolResult(text: told.agent, told: (told.title, told.person))
            } catch {
                return .failure("It could not be checked. \(message(for: error))")
            }
        }
    }

    /// The model is not what whoever asked had read. They get it as it is now.
    func refused(_ why: String, on page: ModelPage, work: inout TurnWork) async -> ToolResult {
        var result = await report(on: page, work: &work, withSource: true)
        result.text = "Not applied: \(why). This is the model now.\n" + result.text
        result.failed = true
        return result
    }

    /// Beside others the newest change of all may be somebody else's, so each takes back only its own. What it changed before
    /// the project was closed and opened again cannot be told apart any more.
    private func takeBack(in document: ModelDocument, on page: ModelPage, work: inout TurnWork) async -> ToolResult {
        work.own.removeAll { !$0.isOf(document) }
        guard let last = work.own.last, let author = work.author else {
            guard work.isAlone else { return .failure("None of your own changes is left to take back, and the newest change may be another agent's.\nChange back what is meant by yourself, or say in your report what to take back.") }
            // Nobody else is at work, so the newest change of all is the one that is meant.
            let steps = await document.past(of: page.view).steps
            let before = steps.indices.filter { steps[$0].counts }.dropFirst().first
            guard let before else { return .failure("There is nothing to take back.") }
            return await goThroughHistory(["do": .string(HistoryDeed.goBack.rawValue), "step": .number(Double(steps.count - before))], in: document, page.now, work: &work)
        }
        guard !work.isStopped else { return .failure(AgentTool.stopped) }
        guard last.view == page.view else { return .failure("You changed that in another idea than the one you work in now. Nothing was changed.") }
        // A value means something else under another choice.
        let reads = last.inverse.values.isEmpty ? [] : page.now.variants.map { SceneThing.value(name: $0) }
        // The scene refuses it when somebody has changed the same since, so that everything else stays as it is now.
        let answer = await page.write(last.inverse, at: last.version, reads: reads, by: author, while: { [work] in !work.isStopped })
        if answer == nil, work.isStopped { return .failure(AgentTool.stopped) }
        if case .outOfDate = answer { return await refused("the person or another agent has changed the same since, and that would be lost", on: page, work: &work) }
        if let why = answer.refusal { return .failure(why) }
        work.own.removeLast()
        work.landed(answer, last.inverse, on: last.version, of: page)
        work.expectation = nil
        return await report(on: page, work: &work, withSource: true)
    }

    /// Take an idea in for an agent that chose it, as the tool for the history does.
    func use(_ idea: SceneViewed, in document: ModelDocument, work: inout TurnWork) async -> ToolResult {
        guard let page = await page(for: &work, of: document) else { return .failure("The project was closed.") }
        return await goThroughHistory(["do": .string(HistoryDeed.useIdea.rawValue)], on: idea, in: document, await page.read(), work: &work)
    }

    /// - Parameter chosen: The idea that is meant, where it is known by more than its name.
    private func goThroughHistory(
        _ input: JSONValue, on chosen: SceneViewed? = nil, in document: ModelDocument, _ now: ModelPage.Reading, work: inout TurnWork
    ) async -> ToolResult {
        guard let deed = input["do"]?.string.flatMap(HistoryDeed.init(rawValue:)) else { return .failure("Say what to do.") }
        let here = now.view
        let past = await document.past(of: here)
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
                let onScreen = view.view == document.view && document.view != here ? ", on the person's screen" : ""
                return "- \(title(view))\(state)\(view.view == here ? ", open now" : onScreen)"
            }
            let lines = steps.enumerated().map { place, step in
                let who = step.isOpening ? "" : step.agents.isEmpty ? " (the person)" : " (\(step.agents.joined(separator: ", ")))"
                let what = step.isOpening ? "how it began" : now.words(for: step.things)
                return "\(place + 1). \(what)\(who)\(now.request(of: step).map { ", for “\($0.prefix(120))”" } ?? "")\(step.counts ? "" : ", taken back")"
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
        var idea = chosen
        if let name = input["idea"]?.string, !name.isEmpty {
            // Two can have one name when the person gave it twice. The one that is still open is meant.
            let named = past.views.filter { title($0).localizedCaseInsensitiveCompare(name) == .orderedSame }
            idea = named.last { $0.end == nil } ?? named.last
            guard idea != nil else { return .failure("No idea is called “\(name)”.\n\(list())") }
        }

        /// Where all was so already there is no step, and Undo would take back the one before. It acts on what is open.
        func undoes(_ answer: SceneAnswer?) -> String {
            switch answer {
            case .landed(let view, _, _) where view != work.view: " It is in “\(past.views.first { $0.view == view }.map(title) ?? "Main")” now, and Undo takes it back there."
            case .landed: " Undo takes this back."
            default: " Nothing had to be changed for it."
            }
        }
        guard deed != .list else { return ToolResult(text: list()) }
        guard !work.isStopped, let page = await page(for: &work, of: document) else { return .failure(AgentTool.stopped) }
        // The screen goes along while it shows what the assistant works in, so that the person sees what they asked for.
        // Once they have turned to something else it stays with that.
        let isWatched = document.view == here && !document.isLook
        let isWanted = { [work] in !work.isStopped }
        let answer: SceneAnswer?
        var done: String
        switch deed {
        case .list: return ToolResult(text: list())
        case .goBack:
            guard let version else { return .failure("Say which step.\n\(list())") }
            guard editIsCurrent(base: work.base, current: now.revision) else {
                var result = await report(on: page, work: &work, withSource: true)
                result.text = "Nothing was done: the person changed the model while you were working. This is the model now.\n" + result.text
                result.failed = true
                return result
            }
            guard !work.version.isEmpty || work.seen == nil else {
                var result = await report(on: page, work: &work, withSource: true)
                result.text = "Nothing was done, because you have not seen the model yet, and going back takes away what came after that step. This is the model now.\n" + result.text
                result.failed = true
                return result
            }
            let seen = work.seenVersion(of: now)
            answer = await page.ask(work.author.map { .takeBack(version, at: seen, by: $0) } ?? .restore(version), while: isWanted)
            done = "The model is what it was at that step.\(undoes(answer))"
        case .startIdea:
            // It may have been turned off since the request was sent.
            guard makesVariants(in: document) else { return .failure(variantsAreOff) }
            guard let name = input["name"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { return .failure("Give it a name.") }
            guard !past.views.contains(where: { title($0).localizedCaseInsensitiveCompare(name) == .orderedSame }) else {
                return .failure("There is a “\(name)” already. Take another name, or go to that one.")
            }
            let new = await document.fork(here, named: name, from: version, by: work.author)
            if let new { work.moves(to: new) }
            answer = new.map { .started(view: $0) }
            done = "The idea “\(name)” is open now, and what you do next lands in it."
        case .goToIdea:
            guard let idea else { return .failure("Say which idea.\n\(list())") }
            guard idea.end == nil else { return .failure("“\(title(idea))” was used or put away, so it cannot be changed.\nTo go on from it, the person can open it in the history and start an idea there.") }
            work.moves(to: idea.view)
            answer = .done
            done = "“\(title(idea))” is open now, and what you do next lands in it."
        case .useIdea, .putAway:
            guard let idea, idea.name != nil else { return .failure("Say which idea. Main itself can be neither used nor put away.\n\(list())") }
            guard deed == .useIdea || idea.end == nil else { return .failure("“\(title(idea))” is not open any more.") }
            let ask: SceneAsk = deed == .useIdea ? .adopt(regardless: false, by: work.author) : .close(by: work.author)
            answer = await document.askForAgent(ask, in: idea.view, while: isWanted)
            // Where it worked may have ended with that.
            _ = await self.page(for: &work, of: document)
            if document.isFixed, !document.isLook, document.view == idea.view { await document.goOn() }
            done = deed == .useIdea ? "“\(title(idea))” was used.\(undoes(answer))" : "“\(title(idea))” is put away. The person can still look at it and use it."
            done += " Open now: \(document.openPage(in: work.view)?.now.idea ?? "Main")."
        }
        switch answer {
        case .landed: work.changes += 1
        case .unchanged, .started, .done: break
        case .conflict(let things):
            return .failure("Nothing was done: \(now.words(for: things)) changed in the idea and in what it was started from.\nAsk the person which one to keep. They can choose the idea's in the history, with “Use this idea”.")
        case .held: return .failure("The person is changing the model at this moment. Nothing was done. Try it again.")
        case .outOfDate:
            var result = await report(on: page, work: &work, withSource: true)
            result.text = "Nothing was done, because the model changed since you read it. This is the model now.\n" + result.text
            result.failed = true
            return result
        case nil where work.isStopped: return .failure(AgentTool.stopped)
        case .closed, .refused, .untested, .worse, nil: return .failure("That could not be done, and nothing was changed.")
        }
        if isWatched, work.view != document.view, await document.handLifted(before: .now + .seconds(20)) { await document.show(work.view) }
        work.expectation = nil
        guard let page = await self.page(for: &work, of: document) else { return ToolResult(text: done) }
        var result = await report(on: page, work: &work, withSource: true)
        result.text = done + "\n" + result.text
        return result
    }

    /// The scene itself makes sure that nothing it goes by has changed, so this needs no newest view of the model.
    private func place(_ input: JSONValue, in document: ModelDocument, on page: ModelPage, _ now: ModelPage.Reading, work: inout TurnWork) async -> ToolResult {
        guard !now.isEmpty, let first = now.items.first else { return .failure("There is nothing to stand beside yet. Make the model first.") }
        guard let name = input["name"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty,
              let side = SceneSide.words.first(where: { $0.word == input["side"]?.string }), let gap = input["gap"]?.number
        else { return .failure("Give a name, a side and a gap.") }
        var other = first
        if let beside = input["beside"]?.string, !beside.isEmpty {
            guard let found = now.thing(called: beside) else { return .failure(now.nothing(called: beside)) }
            other = found
        }
        let there = now.thing(called: name)
        let placing: ScenePlacing.Thing
        var brought = SceneChange(files: [], start: nil, values: [], items: [])
        if input["part"]?.string?.isEmpty == false {
            guard there == nil else { return .failure("There is a “\(name)” already. Leave out part to move it, use change_thing to set it to something else, or give the new one another name.") }
            // What comes with it is no text of the model that anybody has to have read.
            switch await part(from: input, called: name, on: page, now) {
            case .success(let thing): placing = thing
            case .failure(let refusal): return .failure(refusal.words)
            }
        } else if let wanted = input["real_thing"]?.string, !wanted.isEmpty {
            guard there == nil else { return .failure("There is a “\(name)” already. Leave out real_thing to move it, or give the new one another name.") }
            guard let thing = RealThing.with(id: wanted), let copies = await thing.copies(for: now.files) else { return .failure("There is no real thing “\(wanted)”. Nothing was changed.") }
            brought.files = copies.files
            placing = .new(name: name, path: copies.path, files: copies.files, traits: [])
        } else if let named = input["file"]?.string, !named.isEmpty {
            guard there == nil else { return .failure("There is a “\(name)” already. Leave out file and text to move it, or give the new one another name.") }
            guard let path = modelPath(path: named) else { return .failure("\(message(for: AssemblyError.badPath(named))) Nothing was changed.") }
            let text = input["text"]?.string
            guard text != nil || now.files[path] != nil else { return .failure("\(now.noFile(at: path)) Give the text of a new one.") }
            brought.files = text.map { [ProjectFile(path: path, bytes: Data(now.asKept($0, at: path, exactMaker: exactMaker).utf8))] } ?? []
            placing = .new(name: name, path: path, files: brought.files, traits: [])
        } else {
            guard let there else { return .failure(now.nothing(called: name)) }
            guard there.item != other.item else { return .failure("“\(name)” cannot stand beside itself.") }
            placing = .there(item: there.item)
        }
        let besides = now.title(of: other)
        func title(_ item: String) -> String { now.items.first { $0.item == item }.map(now.title) ?? name }
        switch await document.place(ScenePlacing(thing: placing, beside: other.item, side: side.side, gap: gap), in: page.view, by: work.author, while: { [work] in !work.isStopped }) {
        case .notWanted: return .failure(AgentTool.stopped)
        case .nowhere(.tooNarrow(let item, let lacks)):
            return .failure("It does not fit there: “\(title(item))” is in the way, and \(writtenNumber(number: lacks)) mm are missing. Nothing was changed.\nTake another side or a smaller gap, or move that thing first.")
        case .nowhere(.noBox(let item, let trouble)):
            return .failure("“\(title(item))” \(trouble.map { "does not build. \($0)" } ?? "has nothing solid in it.")\nNothing was changed.")
        case .nowhere: return .failure("One of the two is gone. Nothing was changed.")
        case .taken: return .failure("Another file has this path already. Take another path, or leave out text to use that file. Nothing was changed.")
        case .held: return .failure("The person or another agent is changing the scene at this moment. Nothing was changed. Try it again.")
        case .impossible: return .failure("It could not be placed. Nothing was changed.")
        case .done(let proposal, let answer):
            work.landed(answer, brought, on: proposal.version, of: page, undoneBy: .of(proposal.item, proposal.former))
            // What lands in an idea that nobody looks at moves no camera.
            if input["real_thing"] != nil || input["part"] != nil, page.view == document.view { await document.showAll() }
            var result = await report(on: page, work: &work, withSource: !work.hasSeenAll(of: page.now))
            let name = there.map(now.title) ?? name
            let measures = proposal.size.map(writtenNumber).joined(separator: " × ")
            let placed = ["“\(name)” stands \(side.phrase) “\(besides)”, \(writtenNumber(number: max(gap, 0))) mm away. It is \(measures) mm."]
            let unseen = proposal.unseen.isEmpty ? [] : [
                "NOT CHECKED against \(proposal.unseen.map { "“\($0)”" }.joined(separator: ", ")): it, or a part of it, has no shape now, so nobody can say where it stands."
            ]
            result.text = (placed + unseen + proposal.wrong.map { "PROBLEM with its shape: \($0)" } + [result.text]).joined(separator: "\n")
            if !result.failed, !work.isBrief, let seen = await look(at: page, for: work.author, expecting: input["expecting"]?.string ?? "") {
                result.text += "\n\n" + seen.text
                (result.image, result.sight) = (seen.image, seen.sight)
            }
            return result
        }
    }

    /// A thing as a whole. Nothing is built by this.
    private func changeThing(_ input: JSONValue, on page: ModelPage, _ now: ModelPage.Reading, work: inout TurnWork) async -> ToolResult {
        guard let first = now.items.first, !now.isEmpty else { return .failure("There is nothing in the scene yet. Make the model first.") }
        var item = first
        if let name = input["name"]?.string, !name.isEmpty {
            guard let found = now.thing(called: name) else { return .failure(now.nothing(called: name)) }
            item = found
        }
        let title = now.title(of: item)
        var traits: [SceneTrait] = [], done: [String] = []
        var whole: SceneChange?
        if input["take_away"]?.bool == true {
            if item == first {
                guard let others = await page.withoutFirst(now) else { return .failure("“\(title)” is all there is, so it cannot be taken away. Nothing was changed.") }
                whole = others
            }
            (traits, done) = ([.there(is: false)], ["“\(title)” is taken away. Its file \(item.model) is still in the project.\(whole?.start.map { " The project starts with \($0) now." } ?? "")"])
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
                guard item != first || first.name != nil else { return .failure("“\(title)” goes by the project's name. Use rename_project. Nothing was changed.") }
                guard now.thing(called: name).map({ $0.item == item.item }) ?? true else {
                    return .failure("Something is called “\(name)” already. Nothing was changed.")
                }
                traits.append(.name(name: name))
                done.append("“\(title)” is called “\(name)” now.")
            }
        }
        var sources: [SceneThing] = []
        let values = (input["values"]?.array ?? []).compactMap { value -> SceneValue? in
            guard let name = value["name"]?.string, let literal = value["value"]?.string ?? value["value"]?.number.map(writtenNumber) else { return nil }
            return SceneValue(name: name, literal: literal)
        }
        if !values.isEmpty, whole == nil, input["take_away"]?.bool != true {
            guard item != first else { return .failure("Use set_parameters for “\(title)”. Nothing was changed.") }
            let controls = await page.controls(of: item, in: now)
            let known = Set(controls.map(\.name))
            let unknown = values.map(\.name).filter { !known.contains($0) }
            guard unknown.isEmpty else {
                return .failure("“\(title)” has no parameter \(unknown.joined(separator: ", ")). It has: \(known.sorted().joined(separator: ", ")). Nothing was changed.")
            }
            traits += values.map { .value(value: $0) }
            // The same as for the first: the choices, and the files of what nobody has set.
            sources += controls.filter(\.isVariant).map { .item(item: item.item, part: .value(name: $0.name)) }
            let given = Set(values.map(\.name)), set = Set(item.values.map(\.name))
            sources += Set(controls.filter { given.contains($0.name) && !set.contains($0.name) }.flatMap(\.readFrom)).map { .file(path: $0) }
            done.append("“\(title)” has the new values.")
        }
        guard !traits.isEmpty else { return .failure("Say what to change: a colour, a finish, values, a new name, or take_away.") }
        guard !work.isStopped else { return .failure(AgentTool.stopped) }
        let (seen, change) = (work.seenVersion(of: now), whole ?? .of(item.item, traits))
        // The next thing takes the place of the first, so all of it counts, and that nothing else came before it.
        let reads: [SceneThing] = whole == nil ? sources : [.items, .start] + change.items.flatMap { said in
            [ScenePart.there, .model, .name, .place, .material].map { .item(item: said.item, part: $0) }
        }
        let answer = await page.write(change, at: seen, reads: reads, by: work.author, while: { [work] in !work.isStopped })
        switch answer {
        case .landed:
            work.landed(answer, change, on: seen, of: page, undoneBy: now.inverse(of: change))
        case .unchanged: done = ["“\(title)” was like that already."]
        case .held: return .failure("The person or another agent is changing it at this moment. Nothing was changed. Try it again.")
        case .outOfDate:
            var result = await report(on: page, work: &work, withSource: true)
            result.text = "Not applied: “\(title)” was changed since you last saw the whole scene, by somebody else or by yourself. This is the scene now.\n" + result.text
            result.failed = true
            return result
        case nil where work.isStopped: return .failure(AgentTool.stopped)
        case .done, .started, .closed, .conflict, .refused, .untested, .worse, nil: return .failure(answer.refusal ?? "That could not be done, and nothing was changed.")
        }
        var result = await report(on: page, work: &work, withSource: !work.hasSeenAll(of: page.now))
        result.text = (done + [result.text]).joined(separator: "\n")
        return result
    }

    struct NotWritten: Error { var words: String }

    /// The part a tool names, as it is measured now. `nil` when it names none.
    func inspected(_ name: String?, of now: ModelPage.Reading, on page: ModelPage) async -> Result<InspectedPart?, NotWritten> {
        guard let name, !name.isEmpty else { return .success(nil) }
        let parts = (try? await page.measure(now))?.parts ?? []
        guard let part = parts.first(where: { $0.name == name }) ?? InspectedPart(statement: name, in: parts) else {
            return .failure(.init(words: "No part is called \(name). The parts are: \(parts.prefix(40).map(\.name).joined(separator: ", ")). Name one of these, or ask for a body inside one with ask_model."))
        }
        return .success(part)
    }

    /// What a second kernel makes of the model, in words.
    private func twiceMade(_ now: ModelPage.Reading, on page: ModelPage) async -> String {
        do {
            let opinion = try await Router.answer(within: .seconds(90)) { try await page.secondOpinion(now) }
            guard let opinion, let opinion else { return "Second kernel: it took too long, so the volumes are not checked." }
            return opinion.report
        } catch EngineError.Geometry(let reason) {
            return "Second kernel: not checked. \(reason)."
        } catch {
            return "Second kernel: the volumes could not be checked."
        }
    }

    /// The model's files as a tool wants them. Nothing is changed yet.
    private func rewritten(
        _ now: ModelPage.Reading, by tool: AgentTool, _ input: JSONValue
    ) -> Result<(files: [String: String], start: String), NotWritten> {
        let isAnAssembly = "This project is an assembly of several models. Use write_assembly or edit_model, or create a project for a new model."
        switch tool {
        case .writeModel:
            guard let source = input["source"]?.string, !source.isEmpty else { return .failure(.init(words: "The model was empty.")) }
            guard !now.project.isAssembly else { return .failure(.init(words: isAnAssembly)) }
            guard kernel != .replicad || !now.isEmpty else { return .failure(.init(words: "The person chose exact models. Use write_exact_model.")) }
            // Someone who picked OpenSCAD may want an exact model made again in it.
            guard !now.project.isExact || now.isEmpty || kernel == .openscad else {
                return .failure(.init(words: "This project is an exact model. Use write_exact_model or edit_model, or create a project for a new model."))
            }
            return .success(now.replaced(by: source, startingIn: Project.defaultEntry))
        case .writeExactModel:
            guard let source = input["source"]?.string, !source.isEmpty else { return .failure(.init(words: "The model was empty.")) }
            guard !now.project.isAssembly else { return .failure(.init(words: isAnAssembly)) }
            guard kernel != .openscad || !now.isEmpty || namesMaker(text: source) else {
                return .failure(.init(words: "The person chose OpenSCAD for new models. Use write_model."))
            }
            let before = now.project.isExact && !now.isEmpty ? now.source : nil
            return .success(now.replaced(by: exactText(text: source, before: before, usual: exactMaker), startingIn: Project.exactEntry))
        case .writeAssembly:
            do { return .success(try now.assembled(from: input, exactMaker: exactMaker)) } catch {
                return .failure(.init(words: "\(message(for: error)) Nothing was changed."))
            }
        default:
            var files = now.files
            for edit in input["edits"]?.array ?? [] {
                guard let find = edit["find"]?.string, !find.isEmpty, let replace = edit["replace"]?.string else {
                    return .failure(.init(words: "Each edit needs `find` and `replace`. Nothing was changed."))
                }
                let named = edit["file"]?.string.flatMap { $0.isEmpty ? nil : $0 } ?? now.project.start
                guard let path = now.file(at: named)?.path, var text = files[path] else {
                    return .failure(.init(words: "\(now.noFile(at: named)) Nothing was changed."))
                }
                let places = text.ranges(of: find)
                guard places.count == 1, let place = places.first else {
                    return .failure(.init(words: "This text occurs \(places.count) times in \(path), not once. Nothing was changed.\n\(find)"))
                }
                text.replaceSubrange(place, with: replace)
                files[path] = text
            }
            return .success((files, now.project.start))
        }
    }

    /// Wait for the shapes, measure them and describe them. It is all of one version, whatever lands meanwhile.
    func report(on page: ModelPage, work: inout TurnWork, withSource: Bool) async -> ToolResult {
        let now = await page.built()
        // One that has no room for the text goes by the names, values, places and finishes, which are in every report.
        let isWhole = withSource && !work.isBrief
        work.read(now, whole: withSource || work.isBrief)
        var result = ToolResult(text: now.summary(isWhole ? .source : .values), failed: now.failure != nil)
        for fault in await page.partFaults(in: now) { result.text += "\nPROBLEM with a part, which is not built until it is put right: \(fault)" }
        // While it cannot be read nobody can say what is gone, and it is compared with the last one that could.
        if work.listed != now.version, let lost = await page.lost(since: work.listed.isEmpty ? now.version : work.listed, in: now) {
            work.listed = now.version
            if !lost.isEmpty { result.text += "\nSAID OF PARTS THAT ARE NOT IN THE MODEL ANY MORE: \(lost.joined(separator: "; ")). When one of them only has another name now, say the same of that with assign_parts, and remove the old one by its about." }
        }
        guard !result.failed, !now.isEmpty else { return result }
        do {
            let ways = ways(in: now)
            let joined = needsJoinedCheck(isJudged: now.isJudged(for: ways), parts: now.partCount, isLast: false)
            let found = try await page.measure(now, expected: work.expected(at: now.revision), for: ways, joined: joined).report
            result.text += "\n" + found
            result.measured = Measured(text: found, before: now.stamp, after: now.stamp)
            if buildsSlowly(build: now.build?.milliseconds ?? 0) {
                result.text += "\nNOT CHECKED: it builds too slowly to try its sliders at both ends."
            }
        } catch {
            result.text += "\nIt could not be measured. \(message(for: error))"
        }
        if let told = await testsStanding(of: now, on: page, work) { result.text += "\n" + told }
        return result
    }

    /// A picture with what is needed to read it: which way is which, how wide it is and what was expected.
    ///
    /// A model tends to approve of its own work. Its expectation was written before it saw the picture, and the
    /// words beside the picture ask for the differences first.
    func look(
        at page: ModelPage, _ steering: Steering? = nil, asked: JSONValue? = nil, for author: SceneAuthor?, expecting: String
    ) async -> ToolResult? {
        // While it is made the model can change, and the picture still shows the version that it says.
        guard !(await page.read()).isEmpty, let (still, version) = await page.still() else { return nil }
        guard still.building.isEmpty else {
            return ToolResult(text: "There is no picture yet, because this is still being built: \(still.building.joined(separator: ", ")). What is built is kept, so do something else and look again later.")
        }
        let missing = still.missing.map { "NOT IN THE PICTURE, because it does not build: \($0)" }.joined(separator: "\n")
        guard let scene = still.scene else { return still.missing.isEmpty ? nil : ToolResult.failure("There is no picture.\n" + missing) }
        // The system takes the GPU away from an app that has left the screen.
        guard !Host.isInBackground else {
            return ToolResult(text: "There is no picture, because the person is in another app and the model cannot be drawn until they are back. Go by the measurements.")
        }
        let steering = steering ?? Steering()
        let name = steering.focus?.name
        guard let renderer, let box = renderer.box(of: scene, in: steering.focus?.what) else {
            return name.map { .failure("Nothing of \($0) is solid, so there is nothing to look at.") }
        }
        let sight: Vantage
        switch aimSight(wish: steering.wish, target: AimPoint((box.low + box.high) / 2), radius: Vantage.radius(box.low, box.high), usual: ViewDirection.corner.aim) {
        case .seen(let found): sight = Vantage(found, of: version, focus: name)
        case .outOfReach: return .failure("That is too close or too far away to see anything.")
        case .alongCut: return .failure("From there you look along that cut and would see nothing of it. Look from another side, or cut across another axis.")
        }
        guard let picture = await renderer.closeUp(of: scene, like: sight, focus: steering.focus?.what, size: 768) else { return nil }
        let content = SHA256.hash(data: picture).map { String(format: "%02x", $0) }.joined()
        let capture = Capture(view: page.view, sight: sight, asked: asked, by: author?.name, request: author?.request, content: content)
        let number = await store.record(capture, of: page.id)
        let subject = name.map { "\($0), with the rest faded," } ?? "The model"
        var text = "\(number.map { "Picture \($0). " } ?? "")\(subject) \(sight.caption). The picture is \(writtenNumber(number: Double(sight.width.rounded()))) mm wide at its middle."
        if !expecting.isEmpty { text += " You expected: \(expecting)" }
        if !missing.isEmpty { text += "\n" + missing }
        for problem in scene.build.degradations { text += "\nPROBLEM, a shape in the picture is wrong: \(problem)" }
        text += "\nLook at it as an inspector who did not make it. Find what differs from the request first: missing or misplaced features, pieces that float or run into each other, wrong proportions, rough or broken surfaces."
        return ToolResult(text: text, image: picture, sight: sight)
    }

    /// Where a picture is wanted from, and what stays solid in it while the rest is faded.
    struct Steering {
        var wish = AimWish(side: nil, former: nil, goesToFocus: false, right: 0, up: 0, closer: nil, point: nil, radius: nil, cut: .same)
        /// What it is called, which is kept with the picture.
        var focus: (name: String, what: Focus)?
    }

    /// Where an agent wants to look from, in its own words.
    private func steering(_ input: JSONValue, of now: ModelPage.Reading, on page: ModelPage) async -> Result<Steering, NotWritten> {
        func refused(_ words: String) -> Result<Steering, NotWritten> { .failure(.init(words: words)) }
        func numbers(_ name: String, _ count: Int) -> [Double]? {
            let found = input[name]?.array?.compactMap(\.number) ?? []
            return found.count == count && found.allSatisfy(\.isFinite) ? found : nil
        }
        var steering = Steering()
        steering.wish.side = input["from"]?.string.flatMap(ViewDirection.init(rawValue:))?.side
        var former: Vantage?
        if let number = input["like"]?.number {
            guard let capture = await store.capture(Int(exactly: number) ?? 0, of: page.id) else {
                return refused("There is no picture \(writtenNumber(number: number)). Leave `like` out, or give the number of a picture that you were shown.")
            }
            former = capture.sight
            steering.wish.former = former?.sight
        }
        let part = input["part"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        steering.wish.goesToFocus = part != nil
        if let name = part ?? former?.focus {
            if let item = now.items.first(where: { now.title(of: $0).lowercased() == name.lowercased() }), now.items.count > 1 {
                steering.focus = (now.title(of: item), .thing(item == now.items.first ? nil : item.item))
            } else {
                switch await inspected(name, of: now, on: page) {
                case .success(let found): steering.focus = found.map { ($0.name, .part($0)) }
                case .failure(let refusal): return .failure(refusal)
                }
            }
        }
        if input["turn"] != nil {
            guard let turn = numbers("turn", 2), turn.allSatisfy({ abs($0) <= 360 }) else { return refused("`turn` is two numbers of degrees: to the right, then up.") }
            (steering.wish.right, steering.wish.up) = (Int32((turn[0] * 100).rounded()), Int32((turn[1] * 100).rounded()))
        }
        if input["at"] != nil {
            guard let at = numbers("at", 3) else { return refused("`at` is a point: X, Y and Z in millimetres.") }
            steering.wish.point = AimPoint(x: Float(at[0]), y: Float(at[1]), z: Float(at[2]))
        }
        for name in ["closer", "width"] where input[name]?.number.map({ $0 > 0 && $0.isFinite }) == false {
            return refused("`\(name)` must be more than 0.")
        }
        steering.wish.closer = input["closer"]?.number
        steering.wish.radius = input["width"]?.number.map(Vantage.radius)
        if let cut = input["cut"], let across = cut["across"]?.string {
            steering.wish.cut = aimAxis(name: across).map { .across(axis: $0, at: cut["at"]?.number) } ?? .closed
        }
        return .success(steering)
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

extension ModelInWords {
    func summary(withSource: Bool) -> String { summary(withSource ? .source : .values) }

    /// The model as the assistant reads it.
    func summary(_ detail: ModelDetail) -> String {
        var lines: [String] = []
        let (start, overrides) = (project.start, project.overrides)
        if let failure {
            lines.append("It does not build. \(failure)" + (!showsOlder ? "" : "\nThe person still sees the last version that did."))
        } else if let build, let bounds = build.bounds {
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
        } else if isEmpty || build != nil {
            // Where every part is wrong nothing is drawn, and that is no empty model.
            let wrong = (build?.degradations ?? []).map { "PROBLEM, this is not in the model: \($0)" }
            lines += wrong.isEmpty ? ["The model is empty."] : wrong
        } else {
            lines.append("It is still being built.")
        }
        if project.isAssembly {
            lines.append("It is an OpenUSD assembly. It starts in \(start) and its other files are \(files.keys.filter { $0 != start }.sorted().joined(separator: ", ")). A parameter such as Core.cell is a value of the part Core.")
        }
        if items.count > 1 {
            let others = items.dropFirst().map { "“\(title(of: $0))” from \($0.model)\(Self.traits(of: $0))" }
            let first = items.first.map(title) ?? project.name
            lines.append("In the scene beside “\(first)”: \(others.joined(separator: ", ")). The size above is of all of them together, and what is measured below is of “\(first)” alone.")
        }
        if var first = items.first {
            // Its values are among the parameters.
            first.values = []
            let traits = Self.traits(of: first)
            if !traits.isEmpty { lines.append("“\(title(of: first))” itself is\(traits.dropFirst()).") }
        }
        if project.isExact { lines.append("It is an exact model, written in TypeScript with Replicad. It stays in that language.") }
        if !parameters.isEmpty {
            lines.append("Parameters: " + parameters.map { "\($0.name) = \(valueWithUnit(literal: overrides[$0.name] ?? $0.literal, unit: $0.unit))\(overrides[$0.name] == nil ? "" : " (model text says \($0.literal))")" }
                .joined(separator: "; "))
        }
        if !facts.worked.isEmpty {
            lines.append("Worked out: " + facts.worked.map { "\($0.name) \(workedWords(worked: $0, point: ".").text)" }.joined(separator: "; "))
        }
        // How far each goes while the others stay, so that it need not be tried.
        lines += facts.rules.map { "\($0.holds ? "Rule that holds" : "PROBLEM, a rule of the model does not hold"): \($0.name)" }
        if !facts.limits.isEmpty {
            lines.append("With the other values as they are: " + facts.limits.map { "\($0.parameter) at \($0.isMost ? "most" : "least") \(writtenNumber(number: $0.at))" }.joined(separator: "; "))
        }
        return (lines + told(detail: detail).lines).joined(separator: "\n")
    }

    /// The texts of the model, up to what is sensible to send with each request, and the files that are only named there.
    /// The one it starts in comes first. Then come all of an assembly, and of anything else those that something shows.
    func told(detail: ModelDetail) -> (lines: [String], unread: Set<String>) {
        let start = project.start
        guard detail != .values else { return ([], []) }
        let others = files.keys.filter { $0 != start }.sorted()
        let shows = Set(items.map(\.model))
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
        if !item.values.isEmpty { said += ", with \(item.values.map { "\($0.name) = \($0.literal)" }.joined(separator: "; "))" }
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
        "There is no file \(path). The files are: \(files.keys.sorted().joined(separator: ", ")). These come with every project: \(libraryFiles().joined(separator: ", "))."
    }

    /// Files to add, replace and remove as one change. A single model becomes an assembly and stays as a file it can use.
    func assembled(from input: JSONValue, exactMaker: Maker) throws -> (files: [String: String], start: String) {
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
            files[path] = asKept(text, at: path, exactMaker: exactMaker)
        }
        for named in input["remove"]?.array?.compactMap(\.string) ?? [] {
            guard let path = file(at: named)?.path, path != start else { throw AssemblyError.cannotRemove(named) }
            files[path] = nil
        }
        // What an empty project began with.
        if files[Project.defaultEntry]?.allSatisfy(\.isWhitespace) == true { files[Project.defaultEntry] = nil }
        return (files, start)
    }

    /// A file as it is kept. A model of exact shapes says which kernel builds it; a file that others only read does not.
    func asKept(_ text: String, at path: String, exactMaker: Maker) -> String {
        guard path.hasSuffix(".ts"), text.contains("export default") else { return text }
        return exactText(text: text, before: files[path], usual: exactMaker)
    }
}

extension ModelDocument {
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
        case .badPath(let path) where isPartsCopy(path: path): "\(path) belongs to a part from the library, which nobody changes in a project. To set the part, write its choices and values where it is placed: see find_part. A part of the project's own lies in parts/own/, in a folder with its name."
        case .badPath(let path): "“\(path)” cannot be a file here. Use letters, digits, - and _, with the ending .scad, .field, .ts, .tsx or .usda, and give its text."
        case .cannotRemove(let path): "“\(path)” cannot be removed: it is not there, or the model starts in it."
        }
    }
}

// MARK: - Asking the model

/// `ask_model`: the assistant works something out from its own model with a script that is kept nowhere (D608). Without it the
/// only way to a number was to put a script in the model's place that stopped with that number as its error.
extension AgentTool {
    static let askSummary = "Work out numbers from the open model with a short script, which stands beside the model for the moment and is kept nowhere. The model stays exactly as it is, and so does what the person sees. Use it whenever you want to know something that no result has told you: where a face or an edge is, how large a gap is at each end of a slider, whether two parts overlap, or which step of a shape fails. Never put a script that prints or throws into the model itself. For an exact model it is TypeScript with a default export: a function of the values now in force and of `model`, which makes the model again with the values you give it, such as `import { measureVolume } from 'replicad'; export default (values, model) => [1, 2, 3].map((wall) => measureVolume(model({ wall })));`. It can import from the model's files, as in './main', and from 'replicad'. What it returns and what it writes with console.log is the answer; of a solid that is its size, its lowest corner and its volume. For an OpenSCAD model it is OpenSCAD that comes after the model's own text and answers with echo()."

    static let askInput: JSONValue = [
        "type": "object",
        "properties": [
            "about": ["type": "string", "description": "What you want to know, in a few plain words that the person can read."],
            "script": ["type": "string", "description": "The complete script."],
            "file": ["type": "string", "description": "In an assembly: the file of the part it is about, which also says the language. Leave out for a model that is one file."],
        ],
        "required": ["about", "script"], "additionalProperties": false,
    ]
}

extension AppModel {
    /// Nothing here can change the model: the scene has no place to record a question.
    func askModel(_ input: JSONValue, on page: ModelPage, _ now: ModelPage.Reading) async -> ToolResult {
        guard !now.isEmpty else { return .failure("There is no model to ask yet.") }
        guard let script = input["script"]?.string, !script.allSatisfy(\.isWhitespace) else { return .failure("Give the script.") }
        var file: String?
        if let named = input["file"]?.string, !named.isEmpty {
            guard let found = now.file(at: named) else { return .failure(now.noFile(at: named)) }
            file = found.path
        } else if now.project.isAssembly {
            return .failure("Say which part it is about, with `file`.\nThe files are: \(now.files.keys.filter { $0 != now.project.start }.sorted().joined(separator: ", ")).")
        }
        do {
            let answer = try await page.answer(to: script, about: file, of: now)
            return ToolResult(text: answer.isEmpty ? "The script ran and gave nothing. Return a value, or write it out." : answer)
        } catch {
            return .failure("\(message(for: error))\nThis is about the script. The model was not touched.")
        }
    }
}

/// The parts of the library as the assistant reaches them. Every answer is the core's (`core/src/warehouse/door.rs`), and what is
/// said in it is for the assistant, with the names that a person never reads.
extension AppModel {
    /// Search the parts, tell all about one, or list what there is to buy and to make for the open model.
    func findPart(_ input: JSONValue, on page: ModelPage, _ now: ModelPage.Reading) async -> ToolResult {
        guard input["needed"]?.bool == true else {
            guard case .object(var asked) = input else { return .failure("Give a query, or name one part.") }
            asked["needed"] = nil
            return switch await page.findPart(JSONValue.object(asked).text, in: now) {
            case .found(let json): ToolResult(text: json)
            case .refused(let told): .failure(told)
            }
        }
        guard let list = await page.bill(now, designedFor: rule(of: now.project)) else { return .failure("The list could not be made. Ask again.") }
        return ToolResult(text: list.json)
    }

    /// Who makes and sells the parts of the model, how each is made, and what goes on an order. It is a step like the others, and
    /// no shape changes.
    private func assignParts(_ input: JSONValue, on page: ModelPage, _ now: ModelPage.Reading, work: inout TurnWork) async -> ToolResult {
        // One takes over what another is the usual one for, so who is not any more comes first.
        var edits: [BomEdit] = [], notUsual: [BomEdit] = [], usual: [BomEdit] = []
        let known = await page.bill(now, designedFor: rule(of: now.project))
        func words(_ asked: JSONValue, _ names: [(String, String)], of subject: BomSubject) {
            for (field, word) in names { if let value = asked[field]?.string ?? asked[field]?.number.map(writtenNumber) { edits.append(BomEdit(of: subject, word: word, value: value)) } }
        }
        func ends(_ asked: JSONValue, _ subject: BomSubject) {
            if asked["remove"]?.bool == true { edits.append(BomEdit(of: subject, word: nil, value: nil)) }
            if let name = asked["new_name"]?.string, !name.isEmpty { edits.append(BomEdit(of: subject, word: "name", value: name)) }
        }
        let order = [("to", "to"), ("note", "note"), ("sku", "sku"), ("url", "url"), ("pack", "pack")]
        for maker in input["makers"]?.array ?? [] {
            guard let name = maker["name"]?.string, !name.isEmpty else { return .failure("Give each of the makers a name. Nothing was changed.") }
            let this = BomSubject.fact(about: "target:\(name)")
            guard maker["kind"]?.string != nil || known?.makers.contains(where: { $0.name == name }) != false else { return .failure("The project has no “\(name)” yet. Give its kind and what it does. Nothing was changed.") }
            words(maker, [("kind", "kind"), ("url", "url")], of: this)
            if let does = maker["does"]?.array?.compactMap(\.string) {
                if let unknown = does.first(where: { partWayNamed(word: $0) == nil }) { return .failure("Nothing is made by “\(unknown)”. Nothing was changed.") }
                for way in PartWay.all.map(partWayWord) { edits.append(BomEdit(of: this, word: way, value: does.contains(way) ? "yes" : nil)) }
            }
            if let wanted = maker["usual_for"]?.array?.compactMap(\.string) {
                if let unknown = wanted.first(where: { partWayNamed(word: $0) == nil }) { return .failure("Nothing is made by “\(unknown)”. Nothing was changed.") }
                let before = known?.makers.first { $0.name == name }?.usual.map(partWayWord) ?? []
                for way in before where !wanted.contains(way) { notUsual.append(BomEdit(of: .fact(about: "way:\(way)"), word: "to", value: nil)) }
                for way in wanted { usual.append(BomEdit(of: .fact(about: "way:\(way)"), word: "to", value: name)) }
            }
        }
        edits += notUsual + usual
        for purchase in input["purchases"]?.array ?? [] {
            guard let name = purchase["name"]?.string, !name.isEmpty else { return .failure("Give each of the purchases a name. Nothing was changed.") }
            let this = BomSubject.fact(about: "extra:\(name)")
            // One is meant where nobody says how many.
            if purchase["count"]?.number == nil, purchase["remove"]?.bool != true, known?.extras.contains(where: { $0.name == name }) == false { edits.append(BomEdit(of: this, word: "count", value: "1")) }
            words(purchase, [("count", "count"), ("unit", "unit")] + order.dropLast(), of: this)
            ends(purchase, this)
        }
        for part in input["parts"]?.array ?? [] {
            let names = part["names"]?.array?.compactMap(\.string) ?? [], about = part["about"]?.string ?? ""
            guard names.isEmpty != about.isEmpty else { return .failure("Give names or about for each of the parts, and not both. Nothing was changed.") }
            let these = names.isEmpty ? BomSubject.fact(about: about) : .pieces(names: names)
            if let way = part["made"]?.string { edits.append(BomEdit(of: these, word: "way", value: way == "as-stated" ? nil : way)) }
            words(part, order, of: these)
            ends(part, these)
        }
        // A new name and a removal come last, so that what is said of a name in the same call is said of one that is there.
        for maker in input["makers"]?.array ?? [] { ends(maker, .fact(about: "target:\(maker["name"]?.string ?? "")")) }
        guard !edits.isEmpty else { return .failure("Say something of parts, makers or purchases.") }
        switch await saying(edits, on: page, now, work: &work) {
        case .failure(let why): return .failure(why.words)
        case .success(false): return ToolResult(text: "All of that was said already.")
        case .success(true): return ToolResult(text: "It is said. No shape changed. \(await nowhere(on: page))find_part with needed has the list as it is now.")
        }
    }

    /// What goes to somebody who is not there or does not do it. It is kept, and nothing is made by it.
    private func nowhere(on page: ModelPage) async -> String {
        let now = await page.read()
        guard let list = await page.bill(now, designedFor: rule(of: now.project)) else { return "" }
        let all = list.entries.map { ($0.title, $0.to, $0.placed) } + list.stock.map { ($0.title, $0.to, $0.placed) } + list.extras.map { ($0.name, $0.to, $0.placed) }
        let wrong = all.compactMap { title, to, placed in placed.trouble(with: to).map { "\(title): \($0)" } }
        return wrong.isEmpty ? "" : "NOT RIGHT YET: \(wrong.prefix(12).joined(separator: "; ")). "
    }

    /// Say something of the parts in the version that an agent works in, as a step of its own. False when it was so already.
    private func saying(_ edits: [BomEdit], on page: ModelPage, _ now: ModelPage.Reading, work: inout TurnWork) async -> Result<Bool, NotWritten> {
        var now = now
        for _ in 0..<4 {
            guard !work.isStopped else { return .failure(.init(words: AgentTool.stopped)) }
            switch await page.say(edits, of: now, designedFor: rule(of: now.project)) {
            case .same: return .success(false)
            case .refused(let why): return .failure(.init(words: "\(why.told) Nothing was changed."))
            case nil: return .failure(.init(words: "That could not be done, and nothing was changed."))
            case .file(let bytes):
                let change = SceneChange(files: [ProjectFile(path: PartFacts.file, bytes: bytes)], start: nil, values: [], items: [])
                let answer = await page.write(change, at: now.version, by: work.author, while: { [work] in !work.isStopped })
                switch answer {
                case .landed:
                    // It is no text of the model, so nobody has to read it again for it.
                    let texts = work.texts
                    work.landed(answer, change, on: now.version, of: page, undoneBy: await page.before([PartFacts.file], in: now))
                    work.texts = texts
                    return .success(true)
                case .unchanged: return .success(false)
                // Somebody else said something at this moment, and both hold.
                case .outOfDate: now = await page.read()
                case nil where work.isStopped: return .failure(.init(words: AgentTool.stopped))
                case .done, .started, .closed, .conflict, .held, .refused, .untested, .worse, nil: return .failure(.init(words: answer.refusal ?? "That could not be done, and nothing was changed."))
                }
            }
        }
        return .failure(.init(words: "Others are changing this at the moment. Nothing was changed. Try it again."))
    }

    /// How the parts are made in the version that an agent works in.
    private func pickedNow(in session: AgentSession, work: inout TurnWork) async -> [String: PartWay]? {
        guard let document = session.document else { return nil }
        return await page(for: &work, of: document)?.now.plain.picked
    }

    /// The choices and values of `place_beside` as a new thing that shows the part. The copies that the project lacks go with it.
    func part(from input: JSONValue, called name: String, on page: ModelPage, _ now: ModelPage.Reading) async -> Result<ScenePlacing.Thing, NotWritten> {
        var asked: [String: JSONValue] = [:]
        for field in ["part", "set", "follows"] { asked[field] = input[field] }
        return switch await page.part(toPlace: JSONValue.object(asked).text, in: now) {
        case .ready(let path, let files, let values): .success(.new(name: name, path: path, files: files, traits: values.map { .value(value: $0) }))
        case .refused(let told): .failure(.init(words: "\(told)\nNothing was changed."))
        }
    }
}

extension ModelPage {
    func findPart(_ input: String, in reading: Reading) async -> PartsTold { await stage.findPart(input, in: reading.version) }

    func part(toPlace input: String, in reading: Reading) async -> PartsReady { await stage.part(toPlace: input, in: reading.version) }

    /// The change with the parts that it is the first to name, or why there are none. `nil` when the reading is of a version that is gone.
    func withParts(_ change: SceneChange, after reading: Reading) async -> PartsPlanned? { await stage.withParts(change, in: reading.version) }

    /// What is wrong with the copies of parts that a version has, by the names that the assistant has for them.
    func partFaults(in reading: Reading) async -> [String] { await stage.partFaults(in: reading.version) }
}

extension SceneKeeper {
    func findPart(_ input: String, in version: String) -> PartsTold { host.findPart(version: version, input: input) }

    func part(toPlace input: String, in version: String) -> PartsReady { host.partToPlace(version: version, input: input) }

    func withParts(_ change: SceneChange, in version: String) -> PartsPlanned? { host.changeWithParts(version: version, change: change) }

    func partFaults(in version: String) -> [String] { host.partFaults(version: version).map(\.told) }
}

nonisolated extension BomRefusal {
    /// For the assistant.
    var told: String {
        switch self {
        case .unread(why: .newer): "bom.json was written by a newer version of the app, so it cannot be changed here. Tell the person to update the app."
        case .unread(why: .broken): "bom.json is not a table of facts. The person can start it again in the list of what to buy and make."
        case .full: "There is no room for more facts. Take some back first."
        case .long: "A name or a text is too long."
        case .noPiece(let names, isSure: true): "The model has no part called \(names.joined(separator: ", ")). Take the names that find_part with needed gives."
        case .noPiece(let names, _): "\(names.joined(separator: ", ")) was not found, and some of the model cannot be read now. Put that right first. find_part with needed says what it is."
        case .noSuch(let name): "The project has no machine, supplier or purchase called “\(name)”. find_part with needed has those that there are, and a new one needs a kind or a count."
        case .taken(let name): "“\(name)” is taken, so nothing else can have that name."
        case .unclear(let word, let value): "“\(value)” cannot be said as \(word)."
        }
    }
}
