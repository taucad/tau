import Foundation
import Metal

/// What the graphics processor is asked to do for one problem, laid out as Field.metal reads it. The core makes it.
nonisolated struct FieldPlan: Sendable {
    /// One grid, the finest first.
    struct Level: Sendable {
        var points: Int
        var cubes: Data
        var around: Data
        var inverse: Data
        var film: Data
        var parents: Data
        var children: Data
        var matrices: Data
    }

    /// In the core's order.
    enum Kernel: UInt8, CaseIterable, Sendable { case first, turn, rest, down, up, weigh, aim, across, go, total, collect, shift }

    struct Pass: Sendable {
        var kernel: Kernel
        var level: Int
        var a: Float
        var b: Float
        var isSwapped: Bool
        /// What there is goes to the graphics processor after this one.
        var isBreak: Bool
    }

    /// The parts of a solid that also move and turn as a whole.
    struct Lumps: Sendable {
        var count: Int
        var of: Data
        var away: Data
        var order: Data
        var starts: Data
    }

    /// At each point: three for how a solid moves, one for heat, charge and the like.
    var unknowns: Int
    var levels: [Level]
    /// One step of the solve.
    var passes: [Pass]
    var lumps: Lumps?
}

nonisolated enum FieldError: Error { case noGraphics, noMemory, stuck, disagrees, stopped(String) }

/// How a correction stands after some steps.
nonisolated struct FieldProgress: Sendable {
    var steps = 0
    /// How much is still missing, as a share of what was missing at the start.
    var missing = 1.0
    /// What the last steps took on the graphics processor, in seconds, and how many they were.
    var time = 0.0
    var count = 0
}

/// Works out corrections on the graphics processor. It decides nothing: the core says what to do, for how long, and
/// whether an answer is good.
///
/// All its memory goes when it does, and between two corrections it asks nothing of the graphics processor.
actor FieldRunner {
    private struct Grid {
        let points: Int
        let cubes, around, inverse, film, parents, children, matrices: any MTLBuffer
        let answer, missing, step, next: any MTLBuffer
    }

    private struct Lumps {
        let count: Int
        let of, away, order, starts, moves: any MTLBuffer
    }

    private let plan: FieldPlan
    private let queue: any MTLCommandQueue
    private let pipelines: [any MTLComputePipelineState]
    private let grids: [Grid]
    private let lumps: Lumps?
    private let sums, tally: any MTLBuffer
    private let answer, missing, way, pushes: any MTLBuffer
    /// Points whose shares of a sum are added up together.
    private static let group = 128
    /// How a lump moves and turns, in bytes.
    private static let move = 6 * MemoryLayout<Float>.stride

    /// What its buffers hold, in bytes.
    let size: Int

    init(_ plan: FieldPlan, device: any MTLDevice, library: any MTLLibrary) throws {
        guard let queue = device.makeCommandQueue(), let finest = plan.levels.first else { throw FieldError.noGraphics }
        let kind = plan.unknowns == 3 ? "solid" : "flux"
        pipelines = try FieldPlan.Kernel.allCases.map { kernel in
            let name = kernel.isPlain ? "\(kernel)" : "\(kind)_\(kernel)"
            guard let function = library.makeFunction(name: name) else { throw FieldError.noGraphics }
            return try device.makeComputePipelineState(function: function)
        }
        var size = 0
        func room(_ length: Int) throws -> any MTLBuffer {
            // A new buffer holds zeros. One of no length cannot be made.
            guard let buffer = device.makeBuffer(length: max(length, 16), options: .storageModeShared) else { throw FieldError.noMemory }
            size += buffer.length
            return buffer
        }
        func filled(_ data: Data) throws -> any MTLBuffer {
            let buffer = try room(data.count)
            data.withUnsafeBytes { bytes in
                if let start = bytes.baseAddress { buffer.contents().copyMemory(from: start, byteCount: bytes.count) }
            }
            return buffer
        }
        let stride = plan.unknowns * MemoryLayout<Float>.stride
        grids = try plan.levels.map { level in
            let length = level.points * stride
            return Grid(
                points: level.points, cubes: try filled(level.cubes), around: try filled(level.around), inverse: try filled(level.inverse),
                film: try filled(level.film), parents: try filled(level.parents), children: try filled(level.children), matrices: try filled(level.matrices),
                answer: try room(length), missing: try room(length), step: try room(length), next: try room(length)
            )
        }
        lumps = try plan.lumps.map { lumps in
            Lumps(
                count: lumps.count, of: try filled(lumps.of), away: try filled(lumps.away), order: try filled(lumps.order),
                starts: try filled(lumps.starts), moves: try room(lumps.count * Self.move)
            )
        }
        let length = finest.points * stride
        (answer, missing, way, pushes) = (try room(length), try room(length), try room(length), try room(length))
        sums = try room((finest.points / Self.group + 1) * MemoryLayout<SIMD2<Float>>.stride)
        tally = try room(MemoryLayout<FieldTally>.stride)
        self.size = size
        self.plan = plan
        self.queue = queue
    }

    /// A correction for `right`, which has a value for each unknown of the finest grid.
    ///
    /// Before each batch of steps it asks `next` how many to do, and it ends when that says none.
    /// In each step `moves` says how the lumps go, for what is missing on them.
    /// `isFresh` says that a new solve begins; without it the search goes on from the way it was on.
    func correct(_ right: Data, isFresh: Bool, moves: @Sendable (Data) throws -> Data, next: @Sendable (FieldProgress) async throws -> Int) async throws -> Data {
        guard let finest = grids.first, right.count <= missing.length else { throw FieldError.noMemory }
        for buffer in isFresh ? [answer, way, pushes] : [answer] { memset(buffer.contents(), 0, buffer.length) }
        let first = right.withUnsafeBytes { bytes in
            for buffer in [missing, finest.missing] {
                if let start = bytes.baseAddress { buffer.contents().copyMemory(from: start, byteCount: bytes.count) }
            }
            return bytes.bindMemory(to: Float.self).reduce(0.0) { $0 + Double($1) * Double($1) }
        }
        let last = tally.contents().load(as: FieldTally.self)
        tally.contents().storeBytes(of: FieldTally(work: isFresh ? 0 : last.work), as: FieldTally.self)
        var progress = FieldProgress()
        while first > 0 {
            let count = try await next(progress)
            guard count > 0 else { break }
            let start = ContinuousClock.now
            let time = try Self.time(of: try await hand(count, moves: moves), since: start)
            let now = tally.contents().load(as: FieldTally.self)
            progress = FieldProgress(
                steps: Int(now.steps), missing: (Double(now.missing) / first).squareRoot(), time: time, count: count
            )
        }
        return Data(bytes: answer.contents(), count: right.count)
    }

    /// What finished work took on the graphics processor, in seconds. The simulator does not know, so there it is the time
    /// since `start`.
    static func time(of pieces: [any MTLCommandBuffer], since start: ContinuousClock.Instant) throws -> Double {
        for commands in pieces {
            if let error = commands.error { throw FieldError.stopped(error.localizedDescription) }
        }
        #if targetEnvironment(simulator)
        return (ContinuousClock.now - start) / .seconds(1)
        #else
        return pieces.reduce(0) { $0 + $1.gpuEndTime - $1.gpuStartTime }
        #endif
    }

    /// Hands over so many steps, in as many pieces as the plan has breaks and the lumps need, and comes back when the last is done.
    private func hand(_ count: Int, moves: @Sendable (Data) throws -> Data) async throws -> [any MTLCommandBuffer] {
        var pieces: [any MTLCommandBuffer] = []
        var rest = (0..<count).flatMap { _ in plan.passes }[...]
        while !rest.isEmpty {
            let end = rest.firstIndex { $0.isBreak || $0.kernel == .collect }.map { $0 + 1 } ?? rest.endIndex
            guard let commands = queue.makeCommandBuffer(), let encoder = commands.makeComputeCommandEncoder() else { throw FieldError.noGraphics }
            encoder.setThreadgroupMemoryLength(Self.group * MemoryLayout<SIMD2<Float>>.stride, index: 0)
            for pass in rest[..<end] { encode(pass, in: encoder) }
            encoder.endEncoding()
            let isAsking = rest[end - 1].kernel == .collect
            rest = rest[end...]
            pieces.append(commands)
            // They are done in the order in which they were handed over.
            if rest.isEmpty || isAsking { await commands.run() } else { commands.commit() }
            if isAsking, let lumps {
                let found = try moves(Data(bytes: lumps.moves.contents(), count: lumps.count * Self.move))
                guard found.count == lumps.count * Self.move else { throw FieldError.stopped("the lumps got a list of the wrong length") }
                found.withUnsafeBytes { if let start = $0.baseAddress { lumps.moves.contents().copyMemory(from: start, byteCount: $0.count) } }
            }
        }
        return pieces
    }

    private func encode(_ pass: FieldPlan.Pass, in encoder: any MTLComputeCommandEncoder) {
        let grid = grids[pass.level]
        var turn = FieldTurn(a: pass.a, b: pass.b)
        // What most of them take. The numbers are those in Field.metal.
        var taken: [(any MTLBuffer)?] = [
            grid.around, grid.cubes, nil, grid.missing, grid.inverse, grid.answer,
            pass.isSwapped ? grid.next : grid.step, pass.isSwapped ? grid.step : grid.next, sums, grid.matrices, grid.film,
        ]
        switch pass.kernel {
        case .first, .turn, .rest: break
        case .down:
            taken[0] = grid.children
            taken[5] = grids[pass.level - 1].missing
        case .up:
            taken[0] = grid.parents
            taken[3] = grids[pass.level + 1].answer
        case .collect, .shift:
            guard let lumps else { return }
            let isShift = pass.kernel == .shift
            taken = [
                isShift ? lumps.of : lumps.order, isShift ? nil : lumps.starts, nil, isShift ? grid.inverse : grid.missing, lumps.away,
                isShift ? grid.answer : nil, nil, nil, lumps.moves,
            ]
        case .weigh, .aim, .across, .go, .total:
            taken[3] = missing
            taken[6] = way
            taken[7] = pushes
            if pass.kernel != .across { taken[9] = tally }
            if pass.kernel == .go { (taken[2], taken[4]) = (answer, grid.missing) }
            if pass.kernel == .total { taken[0] = nil }
        }
        encoder.setComputePipelineState(pipelines[Int(pass.kernel.rawValue)])
        for (index, buffer) in taken.enumerated() where buffer != nil { encoder.setBuffer(buffer, offset: 0, index: index) }
        if pass.kernel != .go, pass.kernel != .collect, pass.kernel != .shift { encoder.setBytes(&turn, length: MemoryLayout<FieldTurn>.stride, index: 2) }
        if pass.kernel == .total {
            var groups = UInt32((grid.points + Self.group - 1) / Self.group)
            encoder.setBytes(&groups, length: MemoryLayout<UInt32>.stride, index: 0)
        }
        let one = MTLSize(width: 1, height: 1, depth: 1)
        let many = pass.kernel == .collect ? lumps?.count ?? 0 : grid.points
        let threads = pass.kernel == .total ? one : MTLSize(width: many, height: 1, depth: 1)
        encoder.dispatchThreads(threads, threadsPerThreadgroup: pass.kernel == .total ? one : MTLSize(width: Self.group, height: 1, depth: 1))
    }
}

private nonisolated extension FieldPlan.Kernel {
    /// There is only one of it, not one for each kind of field.
    var isPlain: Bool { self == .total || self == .collect || self == .shift }
}

extension MTLCommandBuffer {
    /// Hands it over and comes back when it is done.
    nonisolated(nonsending) func run() async {
        await withCheckedContinuation { answer in
            addCompletedHandler { @Sendable _ in answer.resume() }
            commit()
        }
    }
}

/// Laid out like the `Tally` and `Turn` in Field.h.
private nonisolated struct FieldTurn {
    var a: Float
    var b: Float
}

private nonisolated struct FieldTally {
    /// What the last direction took. The next correction of the same solve goes on from it.
    var work: Float = 0
    var keep: Float = 0
    var far: Float = 0
    var missing: Float = 0
    var steps: UInt32 = 0
}
