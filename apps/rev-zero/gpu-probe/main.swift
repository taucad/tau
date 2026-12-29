// Lends this Mac's graphics processor to `the probe`: a plan comes in on standard input, then one problem after
// the other; each correction goes out on standard output.
import Foundation
import Metal

let input = FileHandle.standardInput, output = FileHandle.standardOutput
func read(_ count: Int) -> Data { var d = Data(); while d.count < count { let m = input.readData(ofLength: count - d.count); if m.isEmpty { exit(0) }; d.append(m) }; return d }
func number() -> Int { Int(read(4).withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }) }
func real() -> Float { read(4).withUnsafeBytes { $0.loadUnaligned(as: Float.self) } }
func data() -> Data { read(number()) }

guard let device = MTLCreateSystemDefaultDevice() else { FileHandle.standardError.write(Data("No graphics processor\n".utf8)); exit(3) }
let library = try await device.makeLibrary(source: String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8), options: nil)
let batch = CommandLine.arguments.count > 2 ? Int(CommandLine.arguments[2]) ?? 4 : 4
if CommandLine.arguments.contains("flow") {
    for (name, bytes) in [("flow_full", 4), ("flow_half", 2)] {
        for side in [64, 96] {
            let speed = try await FlowSpeed.measure(name, bytes: bytes, side: side, steps: 40, device: device, library: library)
            FileHandle.standardError.write(Data("\(name) \(side): \(Int(speed)) million cubes a second\n".utf8))
        }
    }
    exit(0)
}
while true {
    let unknowns = number()
    let levels = (0..<number()).map { _ in FieldPlan.Level(points: number(), cubes: data(), around: data(), inverse: data(), film: data(), parents: data(), children: data(), matrices: data()) }
    let passes = (0..<number()).compactMap { _ in
        let kernel = FieldPlan.Kernel(rawValue: UInt8(number())), level = number(), a = real(), b = real(), swapped = number() == 1
        return kernel.map { FieldPlan.Pass(kernel: $0, level: level, a: a, b: b, isSwapped: swapped) }
    }
    let runner = try FieldRunner(FieldPlan(unknowns: unknowns, levels: levels, passes: passes), device: device, library: library)
    FileHandle.standardError.write(Data("  \(device.name), \(runner.size / 1_048_576) MB\n".utf8))
    while true {
        let share = Double(real())
        if share == 0 { break }
        let isFresh = number() == 1, right = data(), clock = ContinuousClock(), start = clock.now
        let seen = Seen()
        let answer = try await runner.correct(right, isFresh: isFresh) { progress in
            await seen.take(progress)
            return progress.missing <= share || progress.steps >= 400 ? 0 : batch
        }
        let took = clock.now - start, (steps, gpu) = await seen.all
        FileHandle.standardError.write(Data("  \(steps) steps, \(took), of it \(Int(gpu * 1e6)) us on the graphics processor\n".utf8))
        var count = UInt32(steps)
        output.write(Data(bytes: &count, count: 4)); output.write(answer)
    }
}
actor Seen { var steps = 0, gpu = 0.0; var all: (Int, Double) { (steps, gpu) }; func take(_ p: FieldProgress) { steps = p.steps; gpu += p.time } }
