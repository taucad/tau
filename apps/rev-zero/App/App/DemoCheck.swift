#if DEBUG
import MachO
import Metal
import RevZeroCore
import UIKit
import simd

/// Checks for CI to photograph: `--demo analysis`, `analysis-bending`, `analysis-cut`, `analysis-heat`, `analysis-flow`,
/// `analysis-results`, `analysis-slideshow`, `analysis-offered` and `analysis-again`.
enum DemoCheck {
    static func run(_ view: String, in app: AppModel) async throws {
        let example: CheckedExample = view == "analysis-heat" ? .sink : view == "analysis-flow" ? .post : .bracket
        CheckDesk.makeSource = { example }
        _ = started // PROBE
        try await app.create(named: example.name)
        guard let document = app.document else { throw AppError.noExample }
        _ = await document.write(["main.scad": example.source], start: "main.scad")?.value
        await document.settled()
        _ = await app.go(to: .model)
        // The view appears first and finds its size.
        try await Task.sleep(for: .seconds(1))
        guard let canvas = DemoTrial.canvas() else { throw AppError.noExample }
        let desk = document.check
        if view == "analysis-offered" { // PROBE
            for _ in 0..<30 { try await Task.sleep(for: .seconds(3)); probe() }
        }
        if view == "analysis-offered" { return print("demo ready: \(view)") } // lint: allow read by CI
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
            print("analysis: shown \(show.currentPreviewItemIndex + 1) of \(show.numberOfPreviewItems(in: show))") // lint: allow read by CI
        case "analysis-again": try await again(document)
        default: break
        }
        // The camera is on its way to a cut.
        try await Task.sleep(for: .seconds(1))
        print("demo ready: \(view)") // lint: allow read by CI
    }

    // PROBE
    private static let started = Date.now
    private static func probe() {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        _ = withUnsafeMutablePointer(to: &info) { pointer in
            pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        var heap = malloc_statistics_t()
        malloc_zone_statistics(nil, &heap)
        func mb(_ bytes: some BinaryInteger) -> String { String(format: "%.1f", Double(bytes) / 1_048_576) }
        let device = MTLCreateSystemDefaultDevice()
        print("probe: \(Int(-started.timeIntervalSinceNow)) s, all \(mb(info.phys_footprint)), internal \(mb(info.internal)), compressed \(mb(info.compressed)), reusable \(mb(info.reusable)), external \(mb(info.external)), nonvolatile \(mb(info.ledger_purgeable_nonvolatile)), graphics \(mb(info.ledger_tag_graphics_footprint)), media \(mb(info.ledger_tag_media_footprint)), neural \(mb(info.ledger_tag_neural_footprint)), heap used \(mb(heap.size_in_use)) of \(mb(heap.size_allocated)), metal \(mb(device?.currentAllocatedSize ?? 0)), images \(_dyld_image_count())") // lint: allow read by CI
    }

    private static func shows(_ desk: CheckDesk) async throws {
        desk.ask()
        try await DemoTrial.until { desk.paint != nil && desk.stage == .shown }
    }

    /// What is read under a finger is what the result says at that point.
    private static func read(_ canvas: ModelCanvas, _ desk: CheckDesk, _ example: CheckedExample) async throws {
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
        var after: [Double] = []
        for _ in 0..<20 {
            desk.close()
            try await Task.sleep(for: .milliseconds(200))
            try await shows(desk)
            try await Task.sleep(for: .milliseconds(300))
            after.append(Footprint.read()?.now ?? 0)
            probe()
        }
        // What a check leaves behind grows from each stretch to the next. The system adds 5 to 8 MB once in a while, and that
        // comes once.
        let least = [4, 10, 16].map { after[$0..<$0 + 4].min() ?? 0 }
        let (first, second) = (least[1] - least[0], least[2] - least[1])
        print("analysis: 20 checks, memory flat: \(min(first, second) < 2 && first + second < 12), \((first * 10).rounded() / 10) and then \((second * 10).rounded() / 10) MB more, six checks apart") // lint: allow read by CI
        print("analysis: MB after each: \(after.map { Int($0.rounded()) })") // lint: allow read by CI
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
                assumed: ["It is made of aluminium 6061.", "The load is spread evenly over the front of the shelf.", "Four screws hold it to a wall that does not give way."]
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
