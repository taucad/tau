#if DEBUG
import Foundation
import RevZeroCore

/// Answers with everything that a model writes in Markdown, for the eye, and what was read in them, for CI.
enum DemoWords {
    static func answer(for view: String) -> String {
        switch view {
        case "formatting-lists": lists
        case "formatting-wide": wide
        default: table
        }
    }

    static func report(_ view: String) {
        for (place, group) in SaidGroup.all(in: answer(for: view)).enumerated() {
            print("said \(place): \(group.heading.map { "# \(String($0.characters)) " } ?? "")\(group.lines.map(outline).joined(separator: " "))") // lint: allow read by CI
        }
        // Whatever part of an answer is there, no sign of a table is ever seen as words.
        let answer = answer(for: view)
        let broken = answer.indices.filter { end in
            SaidGroup.all(in: saidSoFar(words: String(answer[..<end]))).contains { $0.lines.contains { $0.words?.characters.contains("|") == true } }
        }
        print("said: \(broken.count) of \(answer.count) beginnings show a sign") // lint: allow read by CI
        print("said aloud: \(saidAloud(words: answer).replacing("\n", with: " / "))") // lint: allow read by CI
        print("said first: \(saidFirst(words: answer).replacing("\n", with: " / "))") // lint: allow read by CI
    }

    private static func outline(_ line: SaidGroup.Line) -> String {
        let mark = switch line.mark {
        case nil: ""
        case .dot(let sign), .number(let sign): sign
        case .task(let isDone): isDone ? "done" : "open"
        }
        let content = switch line.content {
        case .words(let words): "\(words.characters.count)"
        case .code(let code): "code\(code.split(separator: "\n").count)"
        case .table(let table): "table\(table.sides.count)x\(table.rows.count)"
        case .quote(let lines): "quote(\(lines.map(outline).joined(separator: " ")))"
        case .rule: "rule"
        }
        return "[\(line.depth)\(mark) \(content)]"
    }

    /// The table directly under words, as models often write it.
    private static let table = """
        The steering wheel has no slider of its own. It follows Steering at exactly **20 to 1**, so ±18° at the road wheels gives one full turn each way.
        | Slider | Limits | Movement |
        |---|---|---|
        | Gear_gate | –7 to 7° | side to side |
        | Gear_shift | –8 to 8° | positive is forward |
        | High_low_range | –9 to 9° | positive is forward |
        | Diff_lock | –6 to 0° | –6 is towards the car's left |
        | Handbrake | 0 to 30° | pulls up |
        | Clutch | 0 to 24° | |

        **Changed from before**
        - The column keeps its 62° angle.
        """

    private static let lists = """
        ### Print it
        1. Turn the cup so that its *flat side* is down.
           - Use a brim of 5 mm.
             - None on a clean plate.
           - Take `0.2 mm` layers.
        2. Print the lid.

        ### Still to do
        - [x] Round the rim
        - [ ] Cut the slot

        ### Good to know
        > PLA goes soft in a hot window.
        > - PETG does not.

        ---

        The walls are ~~2 mm~~ 3 mm. More is in [the guide](https://example.com/guide).
        """

    private static let wide = """
        | Part | Material | Width | Depth | Height | Weight | What to look out for |
        |:--|:-:|--:|--:|--:|--:|---|
        | Cup | PETG | 80 mm | 80 mm | 100 mm | 64 g | The tallest part, so slow the printer down at the top |
        | Tray | PLA | 120 mm | 70 mm | 22 mm | 58 g | Flat floor<br>No brim |

        ```gcode
        M104 S240 ; heat the nozzle for PETG, and wait for it below
        G28
        G1 Z0.2 F1200
        ```
        """
}
#endif
