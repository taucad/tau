import Foundation
import RevZeroCore

/// What a tool gives back to the model.
struct ToolResult {
    var text: String
    var image: Data?
    var failed = false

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
    case writeModel = "write_model"
    case editModel = "edit_model"
    case setParameters = "set_parameters"
    case readModel = "read_model"
    case lookAtModel = "look_at_model"
    case undo
    case show
    case setAppearance = "set_appearance"

    /// Shown while it runs.
    var progress: String {
        switch self {
        case .createProject: "Starting a project"
        case .openProject: "Opening the project"
        case .renameProject: "Renaming"
        case .writeModel: "Building the model"
        case .editModel: "Changing the model"
        case .setParameters: "Adjusting sizes"
        case .readModel: "Checking the model"
        case .lookAtModel: "Looking at the model"
        case .undo: "Undoing"
        case .show: "Moving to another view"
        case .setAppearance: "Changing the appearance"
        }
    }

    private var summary: String {
        switch self {
        case .createProject: "Create an empty project and open it. Follow it with write_model."
        case .openProject: "Open a project from the list on the person's screen."
        case .renameProject: "Rename the open project."
        case .writeModel: "Write the open project's whole OpenSCAD model and build it. Use it for a new model or a redesign; use edit_model for anything smaller. The result reports measurements, problems and parameters, with a picture."
        case .editModel: "Change part of the open model by exact text replacement, then build it. Every `find` must occur exactly once in the current text. Edits apply in order and all together, or not at all. The result is the same as for write_model."
        case .setParameters: "Set values of the open model's existing parameters, exactly as if the person had moved the sliders. Prefer it whenever a parameter already covers the request."
        case .readModel: "Read the open model's current text, parameter values and build result."
        case .lookAtModel: "See the open model from another side, close up on one part, or cut open. Use it for what the picture you already have cannot show: a hidden side, a small feature, a wall or hollow inside."
        case .undo: "Take back the last change to the open model."
        case .show: "Take the person to a view: the model, its sliders, its parts, the conversation, the room (augmented reality) or the project list."
        case .setAppearance: "Make the app light, dark, or follow the phone."
        }
    }

    private var input: JSONValue {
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
        case .writeModel:
            return object(["source": ["type": "string", "description": "The complete OpenSCAD text."], "expect": expect], required: ["source", "expect"])
        case .editModel:
            let edit = object(["find": ["type": "string"], "replace": ["type": "string"]], required: ["find", "replace"])
            return object(["edits": ["type": "array", "items": edit], "expect": expect], required: ["edits", "expect"])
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
            return object(["view": ["type": "string", "enum": views]], required: ["view"])
        case .setAppearance:
            let choices = JSONValue.array(Appearance.allCases.map { .string($0.rawValue) })
            return object(["appearance": ["type": "string", "enum": choices]], required: ["appearance"])
        case .readModel, .undo:
            return object([:], required: [])
        }
    }

    /// The same bytes every time, so the provider's prompt cache holds.
    static let definitions = JSONValue.array(allCases.map { tool in
        ["name": .string(tool.rawValue), "description": .string(tool.summary), "input_schema": tool.input]
    })
}

extension AppModel {
    /// Run one tool. `work` remembers what the assistant last saw of the model.
    func run(_ call: ToolCall, work: inout TurnWork) async -> ToolResult {
        guard let tool = AgentTool(rawValue: call.name) else { return .failure("There is no tool named \(call.name).") }
        guard let input = call.input else { return .failure("The input was cut off. Send it again, shorter.") }

        switch tool {
        case .createProject:
            do {
                try await create(named: input["name"]?.string ?? "Untitled")
            } catch {
                return .failure(message(for: error))
            }
            work.base = document?.revision ?? 0
            return ToolResult(text: "Created and opened. The model is empty.")
        case .openProject:
            guard let id = input["id"]?.string.flatMap(UUID.init(uuidString:)), let project = projects.first(where: { $0.id == id })
            else { return .failure("No project has that id.") }
            do { try await open(project) } catch { return .failure(message(for: error)) }
            guard let document else { return .failure("The project did not open.") }
            work = TurnWork(base: 0)
            return await report(on: document, work: &work, withSource: true)
        case .show:
            guard let destination = input["view"]?.string.flatMap(Destination.init(rawValue:)) else { return .failure("Unknown view.") }
            return await go(to: destination)
                ? ToolResult(text: "Done.") : .failure("Open or create a project first.")
        case .setAppearance:
            guard let choice = input["appearance"]?.string.flatMap(Appearance.init(rawValue:)) else { return .failure("Unknown appearance.") }
            appearance = choice
            return ToolResult(text: "Done.")
        default: break
        }

        guard let document else { return .failure("No project is open. Create or open one first.") }
        switch tool {
        case .renameProject:
            document.rename(input["name"]?.string ?? "")
            return ToolResult(text: "The project is now called \(document.project.name).")
        case .readModel:
            return await report(on: document, work: &work, withSource: true)
        case .lookAtModel:
            await document.settled()
            let direction = input["from"]?.string.flatMap(ViewDirection.init(rawValue:)) ?? .corner
            var part: InspectedPart?
            if let name = input["part"]?.string, !name.isEmpty {
                let parts = (try? await document.engine.inspect(source: document.source, overrides: document.overrideList, expected: nil))?.parts ?? []
                part = parts.first { $0.name == name }
                guard part != nil else { return .failure("No part is called \(name). The parts are: \(parts.prefix(40).map(\.name).joined(separator: ", ")).") }
            }
            return look(at: document, from: direction, part: part, expecting: input["expecting"]?.string ?? "")
                ?? .failure("There is nothing to look at yet.")
        case .undo:
            guard document.canUndo else { return .failure("There is nothing to undo.") }
            document.undo()
            work.expectation = nil
            return await report(on: document, work: &work, withSource: true)
        default: break
        }

        // From here on the tool changes the model, so it must have seen the newest one.
        guard editIsCurrent(base: work.base, current: document.revision) else {
            var result = await report(on: document, work: &work, withSource: true)
            result.text = "Not applied: the person changed the model while you were working. This is the model now.\n" + result.text
            result.failed = true
            return result
        }
        let before = document.scene?.build.instances
        switch tool {
        case .writeModel:
            guard let source = input["source"]?.string, !source.isEmpty else { return .failure("The model was empty.") }
            guard !document.project.isAssembly else {
                return .failure("This project is an assembly of several models. Change its parameters, or create a project for a new model.")
            }
            document.write(source)
        case .editModel:
            var source = document.source
            for edit in input["edits"]?.array ?? [] {
                guard let find = edit["find"]?.string, !find.isEmpty, let replace = edit["replace"]?.string else {
                    return .failure("Each edit needs `find` and `replace`. Nothing was changed.")
                }
                let places = source.ranges(of: find)
                guard places.count == 1, let place = places.first else {
                    return .failure("This text occurs \(places.count) times, not once. Nothing was changed.\n\(find)")
                }
                source.replaceSubrange(place, with: replace)
            }
            document.write(source)
        case .setParameters:
            var values: [String: String] = [:]
            for value in input["values"]?.array ?? [] {
                if let name = value["name"]?.string { values[name] = value["value"]?.string ?? value["value"]?.number.map(Literal.format) }
            }
            let unknown = document.set(values)
            guard unknown.isEmpty else {
                var result = await report(on: document, work: &work, withSource: false)
                result.text = "There is no parameter named \(unknown.joined(separator: ", ")).\n" + result.text
                result.failed = true
                return result
            }
        default: break
        }
        if tool != .setParameters, let expect = input["expect"] {
            work.expectation = Expectation(size: expect["size"]?.array?.compactMap(\.number) ?? [], bodies: expect["bodies"]?.number.flatMap { UInt32(exactly: $0) })
            work.expectedAt = document.revision
            work.look = expect["look"]?.string ?? ""
        }
        var result = await report(on: document, work: &work, withSource: false)
        guard !result.failed else { return result }
        if before == document.scene?.build.instances {
            result.text += "\nNothing visible changed: every shape, place and colour is the same as before."
        } else if tool != .setParameters, let seen = look(at: document, from: .corner, part: nil, expecting: work.look) {
            // Sent along at once: asking for it would cost another round.
            result.text += "\n\n" + seen.text
            result.image = seen.image
        }
        return result
    }

    /// Wait for the build, measure it and describe it.
    private func report(on document: ModelDocument, work: inout TurnWork, withSource: Bool) async -> ToolResult {
        await document.settled()
        work.base = document.revision
        var result = ToolResult(text: document.summary(withSource: withSource), failed: document.failure != nil)
        guard !result.failed, !document.isEmpty else { return result }
        do {
            let expected = work.expected(at: document.revision)
            result.text += "\n" + (try await document.engine.inspect(source: document.source, overrides: document.overrideList, expected: expected)).report
            if document.project.isAssembly {
                result.text += "\nNOT CHECKED: the sliders of an assembly are not tried at both ends."
            } else if (document.scene?.build.milliseconds ?? 0) >= Self.slowBuild {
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
    func look(at document: ModelDocument, from direction: ViewDirection, part: InspectedPart?, expecting: String) -> ToolResult? {
        guard let scene = document.scene, let picture = renderer?.closeUp(of: scene, from: direction, part: part, size: 768) else { return nil }
        let subject = part.map { "\($0.name), with the rest faded," } ?? "The whole model"
        var text = "\(subject) \(direction.caption). The picture is \(Literal.format(Double(picture.width.rounded()))) mm wide at its middle."
        if !expecting.isEmpty { text += " You expected: \(expecting)" }
        text += "\nLook at it as an inspector who did not make it. Find what differs from the request first: missing or misplaced features, pieces that float or run into each other, wrong proportions, rough or broken surfaces."
        return ToolResult(text: text, image: picture.data)
    }
}

extension ModelDocument {
    /// The model as the assistant reads it.
    func summary(withSource: Bool) -> String {
        var lines: [String] = []
        if let failure {
            lines.append("It does not build. \(failure)\nThe person still sees the last version that did.")
        } else if let build = scene?.build, let bounds = build.bounds {
            let size = zip(bounds.min, bounds.max).map { Literal.format($1 - $0) }.joined(separator: " × ")
            let low = bounds.min.map(Literal.format).joined(separator: ", ")
            lines.append("Built: \(size) mm, lowest corner at (\(low)), drawn in \(build.instances.count) pieces.")
            // A wrong boolean must never pass for a good one.
            lines += build.degradations.map { "PROBLEM, the shape on screen is wrong: \($0)" }
            lines += build.warnings.prefix(10).map { "Warning: \($0)" }
        } else {
            lines.append("The model is empty.")
        }
        if project.isAssembly {
            lines.append("It is an OpenUSD assembly in USDA. Its parts are models in files of their own, which you cannot see or change. Prefer set_parameters; a name such as Core.cell is a value of the part Core.")
        }
        if !parameters.isEmpty {
            lines.append("Parameters: " + parameters.map { "\($0.name) = \(literal(of: $0))\(isChanged($0) ? " (model text says \($0.literal))" : "")" }
                .joined(separator: "; "))
        }
        if withSource { lines.append("<model>\n\(source)\n</model>") }
        return lines.joined(separator: "\n")
    }

    /// The text of the part the person tapped.
    var selectedText: String? {
        guard let selection else { return nil }
        let bytes = Array(source.utf8)
        guard Int(selection.upperBound) <= bytes.count else { return nil }
        return String(bytes: bytes[Int(selection.lowerBound)..<Int(selection.upperBound)], encoding: .utf8)
    }
}
