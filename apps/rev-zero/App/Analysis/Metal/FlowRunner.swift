import Foundation
import Metal

/// What the graphics processor needs for one flow, laid out as Flow.metal reads it. The core makes it.
nonisolated struct FlowPlan: Sendable {
    /// An open side of the box.
    struct Side: Sendable {
        /// One `End`.
        var end: Data
        /// How fast the air outside goes at each place.
        var outside: Data
        var width: Int
        var height: Int
    }

    var size: SIMD3<Int>
    /// Sorted by cube, with one of no cube at the end.
    var links: Data
    /// For each cube its first link, or `PLAIN` or `SOLID`.
    var first: Data
    /// One `Air`.
    var air: Data
    /// In the order in which they are renewed.
    var sides: [Side]
}

/// Moves air or water on, step by step, on the graphics processor. It decides nothing: whether the drag has settled is
/// for the core, which adds up what the links felt.
actor FlowRunner {
    /// How a number is kept between two steps. Two bytes are about twice as fast and move a drag by up to two parts in a hundred.
    enum Kept: String, Sendable {
        case full, half

        var stride: Int { self == .full ? 4 : 2 }
    }

    private enum Kernel: String, CaseIterable { case links, collide, open }

    private struct State {
        let kept: Kept
        let pipelines: [Kernel: any MTLComputePipelineState]
        var now, next: any MTLBuffer
    }

    private let plan: FlowPlan
    private let device: any MTLDevice
    private let library: any MTLLibrary
    private let queue: any MTLCommandQueue
    private let links, first, given, felt: any MTLBuffer
    private let outside: [any MTLBuffer]
    private let count: Int
    private var state: State

    /// Begins from `now`, four bytes a number in the core's order.
    init(_ plan: FlowPlan, from now: Data, kept: Kept, device: any MTLDevice, library: any MTLLibrary) async throws {
        guard let queue = device.makeCommandQueue() else { throw FieldError.noGraphics }
        self.plan = plan
        self.device = device
        self.library = library
        self.queue = queue
        count = plan.links.count / 28 - 1
        (links, first) = (try Self.filled(plan.links, on: device), try Self.filled(plan.first, on: device))
        (given, felt) = (try Self.room((count + 1) * 4, on: device), try Self.room((count + 1) * 4, on: device))
        outside = try plan.sides.map { try Self.filled($0.outside, on: device) }
        state = try await Self.state(from: try Self.filled(now, on: device), plan, kept, queue, device, library)
    }

    /// Goes on with more or fewer bytes a number.
    func keep(_ kept: Kept) async throws {
        guard kept != state.kept else { return }
        let full = try await whole()
        state = try await Self.state(from: full, plan, kept, queue, device, library)
    }

    /// Does `steps` steps, and gives what each link felt in all of them, four bytes a number.
    ///
    /// Before each few of them it asks `next` how many to hand over, as a correction does (`FieldRunner`).
    func run(_ steps: Int, next: @Sendable (FieldProgress) async throws -> Int) async throws -> Data {
        memset(felt.contents(), 0, felt.length)
        var progress = FieldProgress()
        while progress.steps < steps {
            let count = min(try await next(progress), steps - progress.steps)
            guard count > 0 else { throw FieldError.stuck }
            guard let commands = queue.makeCommandBuffer(), let encoder = commands.makeComputeCommandEncoder() else { throw FieldError.noGraphics }
            for _ in 0..<count { step(in: encoder) }
            encoder.endEncoding()
            let start = ContinuousClock.now
            await commands.run()
            let time = try FieldRunner.time(of: [commands], since: start)
            let done = progress.steps + count
            progress = FieldProgress(
                steps: done, missing: Double(steps - done) / Double(steps), time: time, count: count
            )
        }
        // It hears of the last ones too, and then has nothing more to hand over.
        _ = try await next(progress)
        return Data(bytes: felt.contents(), count: count * 4)
    }

    /// Where the flow stands, four bytes a number in the core's order.
    func now() async throws -> Data {
        let full = try await whole()
        return Data(bytes: full.contents(), count: Self.numbers(plan) * 4)
    }

    private func step(in encoder: any MTLComputeCommandEncoder) {
        encoder.setBuffer(state.now, offset: 0, index: 0)
        encoder.setBuffer(links, offset: 0, index: 1)
        encoder.setBuffer(given, offset: 0, index: 2)
        encoder.setBuffer(felt, offset: 0, index: 3)
        if count > 0 { dispatch(.links, MTLSize(width: count, height: 1, depth: 1), MTLSize(width: 128, height: 1, depth: 1), in: encoder) }
        encoder.setBuffer(state.next, offset: 0, index: 3)
        encoder.setBuffer(first, offset: 0, index: 4)
        set(plan.air, index: 5, in: encoder)
        let size = MTLSize(width: plan.size.x, height: plan.size.y, depth: plan.size.z)
        dispatch(.collide, size, MTLSize(width: 32, height: 4, depth: 1), in: encoder)
        for (side, outside) in zip(plan.sides, outside) {
            set(side.end, index: 6, in: encoder)
            encoder.setBuffer(outside, offset: 0, index: 7)
            dispatch(.open, MTLSize(width: side.width, height: side.height, depth: 1), MTLSize(width: 16, height: 4, depth: 1), in: encoder)
        }
        (state.now, state.next) = (state.next, state.now)
    }

    private func dispatch(_ kernel: Kernel, _ threads: MTLSize, _ group: MTLSize, in encoder: any MTLComputeCommandEncoder) {
        guard let pipeline = state.pipelines[kernel] else { return }
        encoder.setComputePipelineState(pipeline)
        encoder.dispatchThreads(threads, threadsPerThreadgroup: group)
    }

    private func set(_ data: Data, index: Int, in encoder: any MTLComputeCommandEncoder) {
        data.withUnsafeBytes { bytes in
            if let start = bytes.baseAddress { encoder.setBytes(start, length: bytes.count, index: index) }
        }
    }

    private func whole() async throws -> any MTLBuffer {
        if state.kept == .full { return state.now }
        let full = try Self.room(Self.numbers(plan) * 4, on: device)
        try await Self.turn(state.now, into: full, "half_give", plan, queue, device, library)
        return full
    }

    private static func numbers(_ plan: FlowPlan) -> Int { plan.size.x * plan.size.y * plan.size.z * 19 }

    private static func room(_ length: Int, on device: any MTLDevice) throws -> any MTLBuffer {
        guard let buffer = device.makeBuffer(length: max(length, 16), options: .storageModeShared) else { throw FieldError.noMemory }
        return buffer
    }

    private static func filled(_ data: Data, on device: any MTLDevice) throws -> any MTLBuffer {
        let buffer = try room(data.count, on: device)
        data.withUnsafeBytes { bytes in
            if let start = bytes.baseAddress { buffer.contents().copyMemory(from: start, byteCount: bytes.count) }
        }
        return buffer
    }

    private static func state(
        from full: any MTLBuffer, _ plan: FlowPlan, _ kept: Kept, _ queue: any MTLCommandQueue, _ device: any MTLDevice,
        _ library: any MTLLibrary
    ) async throws -> State {
        var pipelines: [Kernel: any MTLComputePipelineState] = [:]
        for kernel in Kernel.allCases { pipelines[kernel] = try await pipeline("\(kept)_\(kernel)", device, library) }
        let length = numbers(plan) * kept.stride
        let now = try room(length, on: device), next = try room(length, on: device)
        try await turn(full, into: now, "\(kept)_take", plan, queue, device, library)
        return State(kept: kept, pipelines: pipelines, now: now, next: next)
    }

    private static func turn(
        _ from: any MTLBuffer, into to: any MTLBuffer, _ name: String, _ plan: FlowPlan, _ queue: any MTLCommandQueue, _ device: any MTLDevice,
        _ library: any MTLLibrary
    ) async throws {
        let pipeline = try await pipeline(name, device, library)
        guard let commands = queue.makeCommandBuffer(), let encoder = commands.makeComputeCommandEncoder() else { throw FieldError.noGraphics }
        encoder.setComputePipelineState(pipeline)
        encoder.setBuffer(from, offset: 0, index: 0)
        encoder.setBuffer(to, offset: 0, index: 3)
        encoder.dispatchThreads(MTLSize(width: numbers(plan), height: 1, depth: 1), threadsPerThreadgroup: MTLSize(width: 128, height: 1, depth: 1))
        encoder.endEncoding()
        await commands.run()
        if let error = commands.error { throw FieldError.stopped(error.localizedDescription) }
    }

    private static func pipeline(_ name: String, _ device: any MTLDevice, _ library: any MTLLibrary) async throws -> any MTLComputePipelineState {
        guard let function = library.makeFunction(name: name) else { throw FieldError.noGraphics }
        return try await device.makeComputePipelineState(function: function)
    }
}
