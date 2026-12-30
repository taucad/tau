#if DEBUG
import Foundation
import RevZeroCore

/// Answers with everything that a model writes in Markdown, for the eye, and what was read in them, for CI.
enum DemoWords {
    static func answer(for view: String) -> String {
        switch view {
        case "formatting-lists": lists
        case "formatting-wide": wide
        case "formatting-formulas": formulas
        case "formatting-formulas-more": moreFormulas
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
            SaidGroup.all(in: saidSoFar(words: String(answer[..<end]))).contains { $0.lines.contains { $0.words?.characters.contains { "|\\".contains($0) } == true } }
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
        case .formula(_, let spoken): "formula(\(spoken))"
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

    /// The answer that the owner sent a picture of, when formulas were still seen as they are written.
    private static let weighed = #"""
        I calculated them rather than measuring the forces directly: the 25.4 g lid weighs \(0.0254 \times 9.81 \approx 0.249\ \text{N}\). Assuming 30 strands at 45° share that load equally, each carries \(0.249 \div (30 \sin 45^\circ) \approx 0.0117\ \text{N}\) axially; uneven loading could make some forces higher.
        """#

    /// Short enough for the card over the model.
    static let brief = #"The lid weighs \(0.0254 \times 9.81 \approx 0.249\ \text{N}\), so each strand carries \(\frac{1}{30}\) of it."#

    private static let formulas = weighed + "\n\n" + #"""
        ### Will a strand buckle?
        By Euler's formula it holds
        \[
        F_{\text{crit}} = \frac{\pi^2 E I}{(K L)^2}, \qquad I = \frac{\pi d^4}{64}
        \]
        with \(K = 1\), so a strand costs $5 to $10 less than a rod.

        | Strand | \(\sigma = \frac{F}{A}\) | Limit |
        |---|--:|---|
        | Sleeve | \(0.0149\,\text{MPa}\) | \(\le 40\,\text{MPa}\) |
        | Cap | \(3.2 \times 10^{-3}\,\text{MPa}\) | \(\sqrt{\sigma_x^2 + 3\tau^2}\) |
        """#

    private static let moreFormulas = #"""
        - The deflection is \(\delta = \frac{F L^3}{3 E I}\), and **the area** \(A = \pi r^2\).
        - Over the whole length:
          $$\int_0^L w(x)\,dx = \sum_{i=1}^{n} F_i$$

        > In a quote: \(\color{red}{\sigma} > \color{green}{40}\)

        \[ \sigma_v = \sqrt{\tfrac{1}{2}\left[(\sigma_1 - \sigma_2)^2 + (\sigma_2 - \sigma_3)^2 + (\sigma_3 - \sigma_1)^2\right]} \le \frac{R_{p0.2}}{S} \]

        \[ \begin{pmatrix} x' \\ y' \end{pmatrix} = \begin{pmatrix} \cos\theta & -\sin\theta \\ \sin\theta & \cos\theta \end{pmatrix} \begin{pmatrix} x \\ y \end{pmatrix} \]
        """#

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
