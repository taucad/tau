#if DEBUG
import RevZeroCore
import UIKit

/// The panel of a board on the desk for CI to photograph: `--demo bench`, `bench-none`, `bench-refused`, `bench-moving`, `bench-over`,
/// `bench-stopped`, `bench-install`, `bench-choose`, `bench-installed`, `bench-late` and `bench-not-in-build`. The circuit is the
/// example's, and what is said of it is the core's. A simulator has no Bluetooth, so the board alone is made up here. What
/// the core says with one is in `core/examples/electronics_link.txt`.
enum DemoBench {
    static func run(_ view: String, in app: AppModel) async throws {
        guard let example = Example.with(id: "servo-on-a-pico") else { throw AppError.noExample }
        try await app.open(example)
        await app.document?.settled()
        guard let document = app.document else { throw AppError.noExample }
        let installs: [String: BenchInstallStep] = ["bench-install": .supplyOut, "bench-choose": .choose, "bench-installed": .installed, "bench-late": .didNotStart, "bench-not-in-build": .notInBuild]
        if view == "bench-refused" {
            // The servo's orange wire in the 5 V: the four rules of safety pass, and it is not what the circuit says.
            document.write(document.source.replacing("</Bench/Board/Pins/a20>", with: "</Bench/Board/Pins/g1>"))
            await document.settled()
        }
        guard await document.bench.show(shown(view, installs[view] ?? .supplyOut)), let page = document.bench.page else {
            print("demo failed: \(view), \(document.bench.problem ?? "no circuit")") // lint: allow read by CI
            return
        }
        _ = await app.go(to: .model)
        app.panel = view == "bench-over" ? .parameters : .bench
        try await Task.sleep(for: .seconds(1))
        if installs[view] != nil { document.bench.isInstalling = true }
        try await Task.sleep(for: .seconds(1))
        print("wiring: \(page.stands), \(page.plugged.count) plugged, \(page.sliders.count) to move, \((page.unlike + page.rules.flatMap(\.sentences)).joined(separator: " "))") // lint: allow read by CI
        print("bench: \(document.bench.shown.sign.words), stop in sight: \(document.bench.shown.showsStop)") // lint: allow read by CI
        print("demo ready: \(view)") // lint: allow read by CI
    }

    private static func shown(_ view: String, _ step: BenchInstallStep) -> BenchShown {
        let moves = view == "bench-moving" || view == "bench-over"
        let hasBoard = ["bench", "bench-refused", "bench-stopped"].contains(view) || moves
        let needs: BenchNeeds? = view == "bench-refused" ? .meant : !hasBoard ? .board : view == "bench" ? .confirmed : nil
        let sign: BenchSign = moves ? .moves : view == "bench-stopped" ? .stoppedByItself : hasBoard ? .linked : .noBoard
        return BenchShown(
            sign: sign, needs: needs, isAllowed: moves, showsStop: moves, isLinked: hasBoard, isConfirmed: moves || view == "bench-stopped",
            install: step, at: [120, 0, 0, 0, 0, 0, 0, 0]
        )
    }
}
#endif
