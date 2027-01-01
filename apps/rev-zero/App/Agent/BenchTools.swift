import RevZeroCore
import SwiftUI

/// What the assistant does with a circuit: it looks parts up, joins pins, and asks for what the bench panel does (D968, D969).
///
/// A part and a pin are found, and a wire is written, by the core. What a board may do is the core's too: here is no switch
/// that lets one move, and none that this could turn on.
extension AgentTool {
    static let lookUpPartSummary = "Look up an electronic part that the app has, such as a board, a servo or a supply, or find those that fit a word or two: its file, what each pin is called and does, and its limits. Do so before you name a part or a pin of a circuit. It is for what is wired, powered or programmed; for a body to build around, and for everything else that is bought, use find_part. It changes nothing."

    static let connectPinsSummary = "Join two pins of the open circuit with a wire, or take one out, and build it. Name each by its part and what the maker calls it: “Pico GP15” and “Servo SIG”. The app finds the holes of the breadboard and the row of a connector, so never work them out. What a wire is for belongs in a net, which you write with edit_model. The result says where the wire went, whether that is what is meant, and which rules do not pass."

    static let benchSummary = "The circuit on the person's desk, through the board linked to it. `status` says how the board, what is on it, the wiring and the list of what is plugged where stand, and what is still needed before anything may move. `set` moves a value of the program, as the person does with its slider, and works only while they let the board move: go there in small steps and say what moves. `stop` stops the board at once; use it whenever something seems wrong. `install` opens the sheet that puts Rev0 on a board, only when the person asks for that. You cannot confirm the list, let anything move or finish an install: ask them to."

    static var lookUpPartInput: JSONValue {
        [
            "type": "object",
            "properties": ["query": ["type": "string", "description": "The name of a part, such as “Raspberry Pi Pico W”, or one or two words to search for."]],
            "required": ["query"], "additionalProperties": false,
        ]
    }

    static var connectPinsInput: JSONValue {
        [
            "type": "object",
            "properties": [
                "from": ["type": "string", "description": "A pin by its part and its name, such as Pico GP15, or a hole, such as Board a20. To take a wire out, its own name will do, without `to`."],
                "to": ["type": "string", "description": "The other end, named in the same way."],
                "remove": ["type": "boolean", "description": "True takes out the wire between the two."],
            ],
            "required": ["from"], "additionalProperties": false,
        ]
    }

    static var benchInput: JSONValue {
        [
            "type": "object",
            "properties": [
                "do": ["type": "string", "enum": .array(BenchDeed.allCases.map { .string($0.rawValue) })],
                "value": ["type": "string", "description": "For set: the name of the value, as status lists it."],
                "to": ["type": "number", "description": "For set: where it goes, within the least and the most of the value."],
            ],
            "required": ["do"], "additionalProperties": false,
        ]
    }
}

/// What the tool for the bench does.
enum BenchDeed: String, CaseIterable { case status, set, stop, install }

/// What the library has on a part. It reads the library's files, so away from the main actor.
@concurrent nonisolated func partReference(for query: String) async -> String {
    lookUpPart(query: query)
}

/// The file a circuit starts in with a wire more, or one less. `text` is `nil` when nothing changes, and `said` is why.
@concurrent nonisolated func wired(_ files: [String: String], from start: String, _ input: JSONValue) async -> (text: String?, said: String) {
    let change = connectPins(
        files: files.map { ProjectFile(path: $0.key, bytes: Data($0.value.utf8)) }, start: start,
        from: input["from"]?.string ?? "", to: input["to"]?.string ?? "", remove: input["remove"]?.bool == true
    )
    return (change.text, change.said)
}

extension ModelInWords {
    /// Some file of it speaks of a circuit. What only a circuit needs is offered, and told, from then on.
    var hasCircuit: Bool { files.values.contains { benchIsIn(text: $0) } }
}

extension AppModel {
    func useBench(_ input: JSONValue, of document: ModelDocument, work: TurnWork, in session: AgentSession) async -> ToolResult {
        guard let deed = input["do"]?.string.flatMap(BenchDeed.init(rawValue:)) else {
            return .failure("Say what to do: \(BenchDeed.allCases.map(\.rawValue).joined(separator: ", ")).")
        }
        let desk = document.bench
        // It waits for nothing, and nothing refuses it.
        if deed == .stop {
            desk.stopForAssistant()
            return ToolResult(text: "Stopped. Only the person can let it move again.\n\(desk.inWords)", told: ("Stopped the board", "Nothing moves until you let it again."))
        }
        // It may have been edited a moment ago.
        await desk.settled()
        guard !work.isStopped else { return .failure(AgentTool.stopped) }
        guard desk.isCircuit else { return .failure("There is no circuit in this project.") }
        switch deed {
        case .status, .stop: return ToolResult(text: desk.inWords)
        case .set:
            let sliders = desk.page?.sliders ?? []
            guard let named = input["value"]?.string, let to = input["to"]?.number, to.isFinite else { return .failure("Say which value to set, and to what.") }
            guard let slider = sliders.first(where: { $0.name == named }) ?? sliders.first(where: { nameWords(name: $0.name).localizedCaseInsensitiveCompare(nameWords(name: named)) == .orderedSame }) else {
                return .failure(sliders.isEmpty ? "No value of this circuit can be moved." : "There is no value “\(named)”. There are: \(sliders.map(\.name).joined(separator: ", ")).")
            }
            guard (slider.scale.least...max(slider.scale.least, slider.scale.most)).contains(to) else {
                return .failure("“\(slider.name)” goes from \(writtenNumber(number: slider.scale.least)) to \(writtenNumber(number: slider.scale.most)), so it stays where it is.")
            }
            guard desk.setForAssistant(slider, to: to) else {
                let needs = desk.shown.needs.map { " (\($0.words))" } ?? ""
                return .failure("Nothing was set, because the person does not let the board move now\(needs); only they can, in the bench panel.")
            }
            let words = "“\(nameWords(name: slider.name))” goes to \(writtenNumber(number: to))"
            // No finger is on the slider, so whoever listens is told that something on their desk moves.
            AccessibilityNotification.Announcement("\(words)").post()
            return ToolResult(text: "\(words), no faster than the program lets it. Nothing says where the thing itself is, so ask the person what they see.", told: ("Moved what is on your desk", "\(words)."))
        case .install:
            // The screen is the person's own while they are elsewhere.
            guard session === agent, session.document === self.document else { return .failure("The person is in another part of the app, so nothing was opened. Go on without it.") }
            if await move(to: .bench) != nil { return .failure("The bench could not be shown, so nothing was opened.") }
            // The sheet lies over the panel, which has to be there first.
            try? await Task.sleep(for: .seconds(0.6))
            guard !work.isStopped else { return .failure(AgentTool.stopped) }
            guard panel == .bench else { return .failure("The person closed the bench, so nothing was opened.") }
            desk.beginInstall()
            guard desk.isInstalling else { return .failure(desk.fault ?? "The keys of the person's boards could not be read, so nothing was opened.") }
            return ToolResult(text: "The sheet is open. The person does what it says: they hold the button of the board, plug it in and choose its drive. Nothing is on the board yet, and you do not see when it is, so ask for status later.", told: ("Opened what puts Rev0 on a board", "Follow the steps on the sheet."))
        }
    }
}
