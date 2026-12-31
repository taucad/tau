#if DEBUG
import RevZeroCore
import UIKit
import simd

/// Checks for CI to photograph: `--demo analysis`, `analysis-bending`, `analysis-cut`, `analysis-heat`, `analysis-flow`,
/// `analysis-results`, `analysis-slideshow`, `analysis-report`, `analysis-offered`, `analysis-again`,
/// `analysis-live`, `analysis-steps`, `analysis-real` and `analysis-asked`.
enum DemoCheck {
    static func run(_ view: String, in app: AppModel) async throws {
        if view == "analysis-real" { return try await answers(in: app) }
        if view == "analysis-asked" { return try await ask(in: app) }
        let example: CheckedExample = view == "analysis-heat" ? .sink : view == "analysis-flow" ? .post : .bracket
        CheckDesk.makeSource = { example }
        try await app.create(named: example.name)
        guard let document = app.document else { throw AppError.noExample }
        _ = await document.write(["main.scad": example.source], start: "main.scad")?.value
        await document.settled()
        _ = await app.go(to: .model)
        // The view appears first and finds its size.
        try await Task.sleep(for: .seconds(1))
        guard let canvas = DemoTrial.canvas() else { throw AppError.noExample }
        let desk = document.check
        if view == "analysis-offered" { return print("demo ready: \(view)") } // lint: allow read by CI
        if view == "analysis-live" || view == "analysis-steps" { return try await follow(view, example, in: app) }
        try await shows(desk)
        print("analysis: \(desk.field?.name ?? "nothing"), \(desk.paint?.legend.bands ?? 0) bands, bending \(desk.paint?.enlarged ?? 0) times") // lint: allow read by CI
        switch view {
        case "analysis": try await read(canvas, desk, example)
        case "analysis-bending":
            desk.show(1)
            try await DemoTrial.until { desk.paint?.field.name == "Bending" }
        case "analysis-cut": desk.toggleCut()
        case "analysis-results", "analysis-slideshow":
            desk.showsFindings = true
            try await DemoTrial.until { !desk.pictures.isEmpty && !desk.isPicturing }
            for picture in desk.pictures {
                print("analysis: picture: \(picture.caption)") // lint: allow read by CI
                try Data(contentsOf: picture.file).write(to: .documentsDirectory.appending(path: "\(view)-\(picture.id + 1).jpg"))
            }
            guard view == "analysis-slideshow", let last = desk.pictures.last else { break }
            // The results have to be up before anything can open over them.
            try await Task.sleep(for: .seconds(2))
            await app.show(desk.pictures.map(\.file), from: last.file)
            try await DemoTrial.until { AppModel.slideshow != nil }
            try await Task.sleep(for: .seconds(3))
            guard let show = AppModel.slideshow else { break }
            print("analysis: shown \(show.slides.place + 1) of \(show.slides.count)") // lint: allow read by CI
        case "analysis-report":
            desk.showsFindings = true
            try await Task.sleep(for: .seconds(1))
            await desk.writeReport(in: app)
            let reports = await app.store.reports(of: document.id)
            guard let name = desk.report, let report = reports.first(where: { $0.name == name }) else { throw AppError.noExample }
            await desk.writeReport(in: app)
            let count = await app.store.reports(of: document.id).count
            print("analysis: beside it: \(try DemoReports.record(of: report))") // lint: allow read by CI
            print("analysis: the report “\(report.title)” has \(report.pictures.count) pictures, and there is one of it: \(count == 1)") // lint: allow read by CI
            try DemoReports.keepPages(of: report, with: "aluminium")
            desk.openedReport = name
            try await Task.sleep(for: .seconds(2))
        case "analysis-again": try await again(document)
        default: break
        }
        // The camera is on its way to a cut.
        try await Task.sleep(for: .seconds(1))
        print("demo ready: \(view)") // lint: allow read by CI
    }

    /// The pictures that the assistant takes while it checks: in the conversation as they come, or in the steps of what is done.
    private static func follow(_ view: String, _ example: CheckedExample, in app: AppModel) async throws {
        guard let document = app.document, let scene = document.scene, let renderer = app.renderer else { throw AppError.noExample }
        let session = app.agent, call = "demo", outcome = try await example.check(scene)
        if view == "analysis-live" {
            session.send("Does the shelf hold 300 N at the front?")
            try await Task.sleep(for: .seconds(1))
        }
        app.panel = .conversation
        session.note { log in
            log.begin(AgentTool.readModel.done, call: "read")
            log.finish(call: "read", as: AgentTool.readModel.done)
            log.begin("Working out the stress", call: call)
        }
        var counts: [Int] = []
        let first = try await CheckPictures.along(outcome, first: 0, on: scene, renderer: renderer) { taken in
            await session.see(taken, in: call)
            counts.append(session.log?.looks.count ?? 0)
            print("analysis: seen: \(taken.title ?? "") / \(taken.words ?? "")") // lint: allow read by CI
        }
        print("analysis: while it works: \(counts), the assistant got the first: \(first != nil), kept apart: \(session.log?.hasSeen(in: call) == true)") // lint: allow read by CI
        if view == "analysis-steps" {
            session.note { $0.finish(call: call, as: "Worked out the stress") }
            let log = session.log?.closed
            app.drawer = log.map { .work($0) }
            // What was written down is read again.
            let again = try JSONDecoder().decode(WorkLog?.self, from: JSONEncoder().encode(log))
            print("analysis: in the steps: \(again?.looks.compactMap(\.title) ?? [])") // lint: allow read by CI
        }
        try await Task.sleep(for: .seconds(2))
        print("demo ready: \(view)") // lint: allow read by CI
    }

    /// The core's own engine on an example, with the question that comes with it.
    private static func answers(in app: AppModel) async throws {
        guard let example = Example.with(id: "heat-sink") else { throw AppError.noExample }
        try await app.open(example)
        await app.document?.settled()
        _ = await app.go(to: .model)
        try await Task.sleep(for: .seconds(1))
        guard let desk = app.document?.check else { throw AppError.noExample }
        try await DemoTrial.until { desk.isOffered }
        print("study: offered: \(desk.studies.map(\.name)), \(CheckRow.title(for: desk))") // lint: allow read by CI
        for round in 1...2 {
            let began = ContinuousClock.now
            desk.ask()
            try await DemoTrial.until { desk.paint != nil && desk.stage == .shown || desk.problem != nil || desk.stage == .off }
            if let problem = desk.problem { print("study: problem: \(problem)") } // lint: allow read by CI
            for finding in desk.outcome?.findings ?? [] { print("study: \(round): \(finding.name) \(finding.amount), \(finding.verdict.map { "\($0)" } ?? "no limit")") } // lint: allow read by CI
            print("study: \(round): \(began.duration(to: .now))") // lint: allow read by CI
            if round == 1 { desk.close() }
        }
        guard desk.isShown else { throw AppError.noExample }
        print("demo ready: analysis-real") // lint: allow read by CI
    }

    /// What the assistant does with a cooler for a chip: a bare plate gets too hot, and one with fins does not. Then the question
    /// stays in the project with its answer, where the person finds it. Then the same with an arm that has to hold a load.
    private static func ask(in app: AppModel) async throws {
        func cooler(fins: Int) -> String {
            "cube([50, 50, 4]);\nfor (i = [0:1:\(fins) - 1]) translate([0, i * 50 / \(fins), 4]) cube([50, 2, 25]);"
        }
        try await app.create(named: "Cooler")
        guard let document = app.document else { return }
        document.write("cube([50, 50, 4]);")
        await document.settled()
        _ = await app.go(to: .model)
        var work = TurnWork(base: document.revision)
        func call(_ what: String, _ input: JSONValue) async throws {
            let result = await app.run(ToolCall(id: "demo", name: AgentTool.checkModel.rawValue, input: input), work: &work, in: app.agent)
            for (number, line) in result.text.split(separator: "\n").enumerated() {
                print(number == 0 ? "checked: \(what): \(result.failed ? "failed, " : "")\(line)" : "checked:   \(line)") // lint: allow read by CI
            }
            try result.image?.write(to: .documentsDirectory.appending(path: "checked-\(what).jpg"))
        }
        func question(keep: Bool) -> JSONValue {
            [
                "kind": "heat", "name": "The chip at 8 W", "material": "aluminium-6061-t6", "held": [["how": "film", "amount": [25, 10]]],
                "loads": ["chip": ["what": "warmth", "on": ["side": "bottom"], "amount": 8]], "expect": ["hottest": ["below": 105]],
                "expecting": "About 50 °C with fins.", "keep": .bool(keep),
            ]
        }
        let revision = document.revision
        try await call("plate", question(keep: false))
        print("checked: nothing changed: \(document.revision == revision && !document.check.isOffered)") // lint: allow read by CI
        document.write(cooler(fins: 10))
        await document.settled()
        try await call("fins", question(keep: true))
        try await DemoTrial.until { document.check.isOffered }
        print("checked: kept: \(document.check.studies.map(\.name))") // lint: allow read by CI
        print("checked: the project's checks: \(try await standing("The chip at 8 W", in: document, app, &work))") // lint: allow read by CI
        func arm(keep: Bool) -> JSONValue {
            [
                "kind": "strength", "name": "Holds 300 N", "material": "steel-s235", "held": [["how": "fixed", "on": ["side": "left"]]],
                "loads": ["hand": ["what": "push", "on": ["side": "right"], "towards": "down", "amount": 300]], "expect": ["bend": ["below": 5]],
                "expecting": "2.3 mm when it is 5 mm thick.", "keep": .bool(keep),
            ]
        }
        document.write("cube([100, 20, 5]);")
        await document.settled()
        try await call("arm", arm(keep: false))
        document.write("cube([100, 20, 20]);")
        await document.settled()
        try await call("thicker", arm(keep: true))
        print("checked: the project's checks: \(try await standing("Holds 300 N", in: document, app, &work))") // lint: allow read by CI
        // The person sends it from the list, and what was asked goes with it.
        func listed() -> ListedTest? { document.checks.answer?.list.parts.flatMap(\.tests).first { $0.test.title == "Holds 300 N" && $0.state == .passed } }
        try await DemoTrial.until { document.checks.isCurrent && listed() != nil }
        guard let test = listed() else { throw AppError.noExample }
        document.checks.share(test, in: app)
        try await DemoTrial.until { document.checks.busy == nil }
        for report in await app.store.reports(of: document.id) { print("checked: beside it: \(try DemoReports.record(of: report, study: test.test.id))") } // lint: allow read by CI
        try await call("wrong", ["kind": "heat", "name": "The lid", "part": "Lid", "expecting": ""])
        try await Task.sleep(for: .seconds(1))
        print("demo ready: analysis-asked") // lint: allow read by CI
    }

    /// How the project's list has a question that was kept.
    private static func standing(_ title: String, in document: ModelDocument, _ app: AppModel, _ work: inout TurnWork) async throws -> String {
        guard let page = await app.page(for: &work, of: document), let list = await app.tests?.checklist(of: await page.built(), on: page) else { throw AppError.noExample }
        guard let test = (list.parts.flatMap(\.tests) + list.questions).first(where: { $0.test.title == title }) else { return "\(title) is missing" }
        return "\(title): \(test.state), runs again: \(test.isDueWhenAsked)"
    }

    private static func shows(_ desk: CheckDesk) async throws {
        desk.ask()
        try await DemoTrial.until { desk.paint != nil && desk.stage == .shown }
    }

    /// What is read under a finger is what the result says at that point.
    private static func read(_ canvas: ModelCanvas, _ desk: CheckDesk, _ example: CheckedExample) async throws {
        // The view gets the colors a moment after the desk has them.
        try await DemoTrial.until { canvas.paint != nil }
        var worst = 0.0, found = 0
        for column in 1..<8 {
            for row in 1..<12 {
                canvas.read(at: CGPoint(x: canvas.bounds.width * CGFloat(column) / 8, y: canvas.bounds.height * CGFloat(row) / 12))
                guard let spot = desk.tapped else { continue }
                found += 1
                worst = max(worst, abs(spot.value - Double(try example.stress(at: spot.point))))
            }
        }
        // Between two points of the mesh a value is mixed, so it is not quite the same.
        print("analysis: \(found > 8 ? "values are read" : "nothing is read"), at most \((worst * 100).rounded() / 100) MPa beside the result: \(worst < 1)") // lint: allow read by CI
        canvas.read(at: CGPoint(x: 2, y: 2))
        print("analysis: beside the model the worst spot is marked: \(desk.tapped == nil && desk.mark != nil)") // lint: allow read by CI
    }

    private static func again(_ document: ModelDocument) async throws {
        let desk = document.check
        var after: [(heap: Double, all: Double)] = []
        for _ in 0..<12 {
            desk.close()
            try await Task.sleep(for: .milliseconds(200))
            try await shows(desk)
            try await Task.sleep(for: .milliseconds(300))
            after.append(Footprint.held())
        }
        print("analysis: 12 checks, \(Footprint.isFlat(after))") // lint: allow read by CI
        print("analysis: MB after each: \(after.map { Int($0.all.rounded()) })") // lint: allow read by CI
        _ = await document.write(["main.scad": CheckedExample.bracket.source.replacingOccurrences(of: "r=6", with: "r=8")], start: "main.scad")?.value
        await document.settled()
        try await DemoTrial.until { desk.stage == .off }
        print("analysis: after a change the colours are gone: \(desk.paint == nil), and it is offered again: \(desk.isOutdated)") // lint: allow read by CI
    }
}

/// Stands in for the solver with three results of the engine that was tried for the analyses charter, on cubes of 1 mm for
/// the parts and 5 mm for the water. The limits are made up, so that each of the three verdicts is on a picture.
nonisolated enum CheckedExample: CheckSource {
    case bracket, sink, post

    var name: String {
        switch self {
        case .bracket: "Wall bracket"
        case .sink: "Heat sink"
        case .post: "Post in a stream"
        }
    }

    var source: String {
        switch self {
        case .bracket: """
            difference() {
              union() {
                cube([5, 40, 60]);
                translate([0, 0, 55]) cube([60, 40, 5]);
                translate([0, 22.5, 0]) rotate([90, 0, 0]) linear_extrude(5) polygon([[0, 0], [60, 55], [0, 55]]);
              }
              for (y = [8, 32], z = [12, 44]) translate([-1, y, z]) rotate([0, 90, 0]) cylinder(d=5.5, h=7, $fn=32);
              translate([45, 20, 55]) cylinder(r=6, h=6, $fn=48);
            }
            """
        case .sink: """
            cube([60, 60, 5]);
            for (i = [0:8]) translate([1 + 7 * i, 0, 0]) cube([2, 60, 30]);
            """
        case .post: "translate([205, 200, 0]) cylinder(d=100, h=200, $fn=96);"
        }
    }

    @concurrent func check(_ scene: ModelScene) async throws -> CheckOutcome {
        let grids = try Self.grids()
        // Long enough to see that it works.
        try await Task.sleep(for: .milliseconds(300))
        var meshes: [UInt64: GPUMesh] = [:]
        if self != .post { for (key, mesh) in scene.meshes { meshes[key] = mesh.finer(longest: 2) } }
        func parts(_ value: (SIMD3<Float>) -> Float, moves: ((SIMD3<Float>) -> SIMD3<Float>)? = nil) -> [CheckField.Part] {
            scene.build.instances.map { instance in
                guard let mesh = meshes[instance.meshKey] else { return CheckField.Part(onSurface: Data()) }
                let place = simd_float4x4(columnMajor: instance.transform)
                let points = (0..<mesh.vertices.length / GPUMesh.vertexStride).map { index -> SIMD3<Float> in
                    let at = mesh.vertices.contents().advanced(by: index * GPUMesh.vertexStride).assumingMemoryBound(to: Float.self)
                    return (place * SIMD4(at[0], at[1], at[2], 1)).direction
                }
                return CheckField.Part(
                    onSurface: points.map(value).withUnsafeBytes { Data($0) },
                    moves: moves.map { move in points.flatMap { point -> [Float] in let move = move(point); return [move.x, move.y, move.z] }.withUnsafeBytes { Data($0) } }
                )
            }
        }
        switch self {
        case .bracket:
            let worst = grids.stress.most, bends = { @Sendable (point: SIMD3<Float>) in grids.bends(at: point) }
            return CheckOutcome(
                name: "300 N on the front of the shelf",
                findings: [
                    CheckFinding(name: "Stress", value: Double(worst.value), unit: "MPa", off: 0.15, limit: (.below, 138), at: worst.at),
                    CheckFinding(name: "Bending", value: 0.0246, unit: "mm", off: 0.02, limit: (.below, 0.02), at: [60, 20, 60]),
                ],
                fields: [
                    // The colours end below the worst spot, which is a small one at a screw.
                    CheckField(name: "Stress", unit: "MPa", parts: parts({ grids.stress.value(at: $0) }, moves: bends), inside: grids.stress.inside, top: 10),
                    CheckField(name: "Bending", unit: "mm", parts: parts({ simd_length(bends($0)) }, moves: bends), inside: nil, top: nil),
                ],
                meshes: meshes,
                assumed: Self.taken, answer: try Self.shelf(worst: Double(worst.value))
            )
        case .sink:
            let worst = grids.heat.most
            return CheckOutcome(
                name: "15 W under the base",
                findings: [CheckFinding(name: "Warmer than the air", value: Double(worst.value), unit: "K", off: 0.03, limit: (.below, 22.5), at: worst.at)],
                fields: [CheckField(name: "Warmer than the air", unit: "K", parts: parts { grids.heat.value(at: $0) }, inside: grids.heat.inside, top: nil)],
                meshes: meshes,
                assumed: ["It is made of aluminium 6061.", "Still air takes the heat away, 25 W from each square metre for each kelvin."]
            )
        case .post:
            return CheckOutcome(
                name: "Slow water round a post",
                findings: [CheckFinding(name: "Drag coefficient", value: 5.61, unit: "", off: 0.02, limit: nil, at: nil)],
                fields: [CheckField(name: "Speed", unit: "× the mean", parts: [], inside: grids.speed.inside, top: nil)],
                assumed: ["The post stands between two walls.", "The water has a Reynolds number of 20, so it flows without eddies that come and go."]
            )
        }
    }

    private static let taken = ["It is made of aluminium 6061.", "The load is spread evenly over the front of the shelf.", "Four screws hold it to a wall that does not give way."]

    /// The bracket's question with its made-up answer, for the record beside a report.
    private static func shelf(worst: Double) throws -> StudyAnswer {
        let study = try studyFromJson(text: """
        {
          "name": "300 N on the front of the shelf", "kind": "strength", "material": "aluminium-6061-t6",
          "held": [{ "how": "fixed", "on": { "side": "left" } }],
          "loads": { "shelf": { "what": "push", "on": { "side": "right" }, "amount": [0, 0, -300] } },
          "expect": { "stress": { "below": 138 }, "bend": { "below": 0.02 } }
        }
        """)
        func number(_ name: String, _ value: Double, _ unit: String, off: Double) -> TestNumber {
            TestNumber(name: name, value: value, unit: unit, least: value * (1 - off), most: value * (1 + off), limit: nil)
        }
        let numbers = [number("Stress", worst, "MPa", off: 0.15), number("Bending", 0.0246, "mm", off: 0.02)]
        let result = TestResult(met: .no, words: "The shelf bends by 0.0246 mm, of 0.02 mm allowed.", numbers: numbers, when: UInt64(Date.now.timeIntervalSince1970), tookMilliseconds: 14_200, assumed: taken)
        return StudyAnswer(asked: AskedStudy(file: "studies/shelf.json", study: study, reads: Data("bracket".utf8)), result: result)
    }

    func stress(at point: SIMD3<Float>) throws -> Float { try Self.grids().stress.value(at: point) }

    /// Values on cubes, x first and z last, and none where there is nothing.
    struct Grid: Sendable {
        var inside: CheckField.Inside

        var most: (value: Float, at: SIMD3<Float>) {
            let best = inside.values.indices.filter { inside.values[$0].isFinite }.max { inside.values[$0] < inside.values[$1] } ?? 0
            let row = best / inside.cells.x
            let cell = SIMD3<Float>(Float(best % inside.cells.x), Float(row % inside.cells.y), Float(row / inside.cells.y))
            return (inside.values[best], inside.origin + (cell + 0.5) * inside.side)
        }

        /// Mixed from the cubes around a point that have a value.
        func value(at point: SIMD3<Float>) -> Float {
            let place = (point - inside.origin) / inside.side - 0.5, low = place.rounded(.down), share = place - low
            var sum: Float = 0, weight: Float = 0
            for corner in 0..<8 {
                let step = SIMD3<Int>(corner & 1, corner >> 1 & 1, corner >> 2)
                let cell = SIMD3<Int>(Int(low.x), Int(low.y), Int(low.z)) &+ step, cells = inside.cells
                guard all(cell .>= 0), all(cell .< cells) else { continue }
                let row: Int = cell.y + cells.y * cell.z
                let value: Float = inside.values[cell.x + cells.x * row]
                guard value.isFinite else { continue }
                let part = max(CheckedExample.part(of: step, share), 1e-4)
                sum += value * part
                weight += part
            }
            return weight > 0 ? sum / weight : .nan
        }
    }

    /// How much one of the eight corners of a cube counts for a point in it.
    static func part(of corner: SIMD3<Int>, _ share: SIMD3<Float>) -> Float {
        var part: Float = 1
        for axis in 0..<3 { part *= corner[axis] == 1 ? share[axis] : 1 - share[axis] }
        return part
    }

    struct Grids: Sendable {
        var stress, heat, speed: Grid
        /// At the points of a grid of 4 mm, 16 by 11 by 16, in micrometres.
        var moves: [Float]

        func bends(at point: SIMD3<Float>) -> SIMD3<Float> {
            let place = simd_clamp(point / 4, .zero, [14.999, 9.999, 14.999]), low = place.rounded(.down), share = place - low
            var sum = SIMD3<Float>.zero
            for corner in 0..<8 {
                let step = SIMD3<Int>(corner & 1, corner >> 1 & 1, corner >> 2)
                let node = SIMD3<Int>(Int(low.x), Int(low.y), Int(low.z)) &+ step
                let row: Int = node.y + 11 * node.z
                let at: Int = 3 * (node.x + 16 * row)
                sum += SIMD3<Float>(moves[at], moves[at + 1], moves[at + 2]) * CheckedExample.part(of: step, share)
            }
            return sum / 1000
        }
    }

    static func grids() throws -> Grids {
        guard let url = Bundle.main.url(forResource: "DemoCheck", withExtension: "bin") else { throw AppError.noExample }
        let data = try NSData(contentsOf: url).decompressed(using: .zlib) as Data
        let numbers = data.withUnsafeBytes { $0.bindMemory(to: Float16.self).map(Float.init) }
        guard numbers.count == 44_048 else { throw AppError.noExample }
        func grid(_ from: Int, _ cells: SIMD3<Int>, side: Float, layers: Int = 1) -> Grid {
            let count: Int = cells.x * cells.y * cells.z
            let layer = Array(numbers[from..<from + count])
            let values = Array(repeating: layer, count: layers).flatMap { $0 }
            return Grid(inside: CheckField.Inside(cells: SIMD3<Int>(cells.x, cells.y, cells.z * layers), side: side, origin: .zero, values: values))
        }
        return Grids(
            stress: grid(0, [30, 20, 30], side: 2), heat: grid(26_448, [30, 30, 15], side: 2),
            // The flow is the same at every height.
            speed: grid(39_948, [100, 41, 1], side: 10, layers: 20), moves: Array(numbers[18_000..<26_448])
        )
    }
}
#endif
