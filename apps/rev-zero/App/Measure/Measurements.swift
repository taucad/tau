import Foundation
import Observation
import os
import QuartzCore
import RevZeroCore

/// How fast this device really is: a tally of builds, pictures, memory, heat and models on the device.
///
/// It holds times and sizes, and no names, words or models. It stays on the device until the person shares the
/// report from Settings. It goes on from one start of the app to the next, and begins again with a new version.
@Observable
final class Measurements {
    private(set) var log = MeasurementLog()
    /// Where the timing of the examples is, while it runs.
    private(set) var trial: Trial?

    /// Builds that are running now, because pictures come later while one does.
    @ObservationIgnored private var building = 0
    @ObservationIgnored private var lastRoomPicture: Double?
    @ObservationIgnored private var lastPicture: (run: UUID, time: Double)?
    /// What the app began last, in words, so that a long wait can be put down to it.
    @ObservationIgnored private var latest: (what: String, time: Double)?
    /// The heat since when. `nil` while the app is away.
    @ObservationIgnored private var warmth: (state: ProcessInfo.ThermalState, since: ContinuousClock.Instant)?
    /// The system's own figure for the most memory cannot be set back, so after starting again only a higher one counts.
    @ObservationIgnored private var earlierMost = 0.0
    @ObservationIgnored private var isLoaded = false
    @ObservationIgnored private var saving: Task<Void, Never>?
    @ObservationIgnored private var trialTask: Task<Void, Never>?
    /// The timing of an analysis, while it runs.
    private(set) var fieldTask: Task<Void, Never>?
    /// How many examples both kernels have built, while that is timed.
    private(set) var kernelsDone: Int?
    @ObservationIgnored private var kernelTask: Task<Void, Never>?

    /// Only one thing is timed at a time, because two would slow each other down.
    var isTiming: Bool { trial != nil || fieldTask != nil || kernelsDone != nil }

    // MARK: - Life cycle

    func start() async {
        guard !isLoaded else { return }
        if let old = await Self.read(), old.version == log.version {
            log = old
            // It was in use when it was last written, so it did not end by being put away.
            if old.isInUse {
                log.endings += 1
                // Then the lines so far are all there is, and the next one says what was being done.
                if let last = log.kernelTrial?.last, last != "Done", last != "Stopped", !last.hasPrefix("Failed") {
                    log.kernelTrial?.append(KernelTiming.closed)
                }
            }
        }
        log.starts += 1
        isLoaded = true
        resume()
    }

    func resume() {
        guard isLoaded else { return }
        log.isInUse = true
        noteHeat()
        save()
    }

    func pause() async {
        guard isLoaded else { return }
        // Work in the background is slower and would be ended by the system.
        stopTrial()
        stopFieldTrial()
        stopKernelTrial()
        noteHeat()
        warmth = nil
        // Nothing is drawn while the app is away, and that is no delay.
        lastPicture = nil
        lastRoomPicture = nil
        noteMemory()
        log.isInUse = false
        saving?.cancel()
        await Self.write(log)
    }

    func startAgain() {
        log = MeasurementLog()
        log.starts = 1
        earlierMost = Footprint.read()?.most ?? 0
        lastPicture = nil
        lastRoomPicture = nil
        warmth = nil
        resume()
    }

    /// Two seconds after the last thing that was counted.
    private func save(soon: Bool = false) {
        guard isLoaded else { return }
        saving?.cancel()
        saving = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(soon ? 0 : 2)) } catch { return }
            guard let log = self?.log else { return }
            await Self.write(log)
        }
    }

    // MARK: - What is counted

    func buildBegan() { building += 1 }

    /// `time` is from asking for the model to having it ready to draw.
    func buildEnded(_ result: Result<ModelScene, any Error>, startingIn start: String, source: String, in time: Duration) {
        building -= 1
        switch result {
        case .success(let scene):
            log.builds["\(Self.kernel(of: scene.build, startingIn: start, source: source)), \(Self.extent(of: scene.build))", default: Tally()]
                .add(time / .milliseconds(1))
        case .failure(EngineError.Cancelled): break
        case .failure: log.builds["\(Self.kernel(startingIn: start, source: source)), failed", default: Tally()].fail()
        }
        noteKernels()
        noteMemory()
        noteHeat()
        save()
    }

    /// What the kernels for exact shapes counted themselves since the last look.
    private func noteKernels() {
        for time in takeKernelTimes() { log.kernels[time.what, default: Tally()].add(time.amount) }
    }

    /// A picture of the model reached the screen. `run` tells one movement from the next: between them nothing is
    /// drawn, and that is no delay.
    func showed(at time: Double, run: UUID, rate: Int) {
        // The system says 0 for a picture it dropped. The next one's gap then shows it.
        guard time > 0 else { return }
        if let lastPicture, lastPicture.run == run {
            log.pictures[building > 0 ? "Model, while it is built" : "Model", default: Pictures()].add(after: time - lastPicture.time, rate: rate)
            if time - lastPicture.time > 0.05 { waited(from: lastPicture.time, to: time) }
        }
        lastPicture = (run, time)
    }

    /// The app begins something that can hold up the pictures.
    func began(_ what: String) { latest = (what, CACurrentMediaTime()) }

    private func waited(from start: Double, to end: Double) {
        // What began longer than a second before is over.
        let cause = latest.flatMap { $0.time > start - 1 && $0.time < end ? $0.what : nil } ?? (building > 0 ? "building the model" : "nothing known")
        log.waits[cause, default: Tally()].add((end - start) * 1_000)
    }

    /// The graphics processor finished a picture of the model. One that it gave up has no time.
    func drew(in milliseconds: Double) {
        if milliseconds > 0 { log.room["Outside the room", default: Tally()].add(milliseconds) }
    }

    /// A picture of the room, or work on one.
    func counted(_ report: RoomReport) {
        switch report {
        case .refreshed(let end): log.refreshes[end.rawValue, default: 0] += 1
        case .shown(let time, let rate):
            guard time > 0 else { return }
            // Longer than any stutter is time spent elsewhere.
            if let lastRoomPicture, time - lastRoomPicture < 2 {
                log.pictures[building > 0 ? "Room, while the model is built" : "Room", default: Pictures()].add(after: time - lastRoomPicture, rate: rate)
            }
            lastRoomPicture = time
        case .drawn(let milliseconds, let side): log.room["Model drawn, \(side) % of the screen's side", default: Tally()].add(milliseconds)
        case .filled(let milliseconds): log.room["Camera's picture, of that", default: Tally()].add(milliseconds)
        case .turned(let milliseconds): log.room["Last picture turned", default: Tally()].add(milliseconds)
        case .worked(let milliseconds): log.room["Main thread, for one refresh", default: Tally()].add(milliseconds)
        case .changed(let milliseconds): log.room["Main thread, for a change of the model", default: Tally()].add(milliseconds)
        case .handed(let milliseconds): log.room["Main thread, RealityKit, of that", default: Tally()].add(milliseconds)
        }
    }

    /// A model on the device, such as the one that picks the assistant's model, was read into memory.
    func loaded(_ model: String, in time: Duration) {
        log.models["\(model), loading", default: Tally()].add(time / .milliseconds(1))
        noteMemory()
        save()
    }

    /// It answered. `tokens` is how many it wrote, if it writes.
    func answered(_ model: String, in time: Duration, tokens: Int? = nil) {
        log.models["\(model), answering", default: Tally()].add(time / .milliseconds(1))
        if let tokens, tokens > 0, time > .zero {
            let seconds: Double = time / .seconds(1)
            log.tokensPerSecond[model, default: Tally()].add(Double(tokens) / seconds)
        }
        noteMemory()
        noteHeat()
        save()
    }

    func failed(_ model: String) {
        log.models["\(model), answering", default: Tally()].fail()
        save()
    }

    func warnedOfMemory() {
        log.memoryWarnings += 1
        noteMemory()
        save()
    }

    private func noteMemory() {
        guard let memory = Footprint.read() else { return }
        log.mostMemory = max(log.mostMemory, memory.most > earlierMost ? memory.most : memory.now)
    }

    /// Add the time since the last look to the state the device was in then.
    func noteHeat() {
        let now = ContinuousClock.now
        if let warmth { log.heat[Self.name(of: warmth.state), default: 0] += (now - warmth.since) / .seconds(1) }
        warmth = (ProcessInfo.processInfo.thermalState, now)
    }

    // MARK: - Names

    nonisolated static func name(of heat: ProcessInfo.ThermalState) -> String {
        switch heat {
        case .nominal: "cool"
        case .fair: "warm"
        case .serious: "hot"
        case .critical: "too hot"
        @unknown default: "unknown"
        }
    }

    nonisolated static func kernel(of build: Build? = nil, startingIn start: String, source: String) -> String {
        guard modelKind(path: start) == .assembly else { return kernel(of: start, uses: source) }
        let parts = Set((build?.readFiles ?? []).compactMap(kernelName)).sorted()
        return parts.isEmpty ? "Assembly" : "Assembly of \(parts.joined(separator: " and "))"
    }

    private nonisolated static func kernel(of path: String, uses source: String) -> String {
        let name = kernelName(path) ?? "Other"
        if name == "Replicad", makerOf(text: source) == .solidGrad { return "SolidGrad" }
        // The library is read whole at every change, so it has times of its own.
        return name == "OpenSCAD" && source.contains("BOSL2/") ? "OpenSCAD with BOSL2" : name
    }

    private nonisolated static func kernelName(_ path: String) -> String? {
        switch modelKind(path: path) {
        case .solids: "OpenSCAD"
        case .exact: "Replicad"
        case .lattice: "Lattice"
        case .board: "Circuit board"
        case .assembly, nil: nil
        }
    }

    private static func extent(of build: Build) -> String {
        if build.rebuiltParts == 0 { return "nothing to make" }
        return build.reusedParts == 0 ? "all made" : "some made"
    }

    // MARK: - The examples

    func startTrial(renderer: Renderer) {
        guard !isTiming else { return }
        trial = Trial(done: 0)
        log.trial = TrialLog(heatBefore: Self.name(of: ProcessInfo.processInfo.thermalState))
        trialTask = Task { [weak self] in
            for await row in Trial.rows(device: renderer.device) {
                guard let self, trialTask != nil else { return }
                log.trial?.rows.append(row)
                trial?.done += 1
                // Read while the example was in memory, which it may no longer be.
                log.mostMemory = max(log.mostMemory, row.memory ?? 0)
                noteMemory()
                noteHeat()
            }
            guard let self else { return }
            if log.trial?.rows.count == Trial.count { log.trial?.heatAfter = Self.name(of: ProcessInfo.processInfo.thermalState) }
            _ = takeKernelTimes()
            trial = nil
            trialTask = nil
            save()
        }
    }

    /// What was timed so far is kept.
    func stopTrial() { trialTask?.cancel() }

    // MARK: - An analysis

    func startFieldTrial(renderer: Renderer) {
        guard !isTiming else { return }
        log.analysis = []
        fieldTask = Task { [weak self] in
            do {
                try await FieldTrial.lines(device: renderer.device) { [weak self] line in
                    self?.log.analysis?.append(line)
                    self?.noteMemory()
                    self?.noteHeat()
                }
            } catch is CancellationError {
                self?.log.analysis?.append("Stopped")
            } catch {
                self?.log.analysis?.append("Failed: \(error)")
            }
            self?.fieldTask = nil
            self?.save()
        }
    }

    func stopFieldTrial() { fieldTask?.cancel() }

    // MARK: - Both kernels

    func startKernelTrial(_ examples: [Example] = KernelTiming.examples) {
        guard !isTiming else { return }
        log.kernelTrial = []
        kernelsDone = 0
        kernelTask = Task { [weak self] in
            do {
                try await KernelTiming.run(examples) { [weak self] lines, isDone in
                    guard let self else { return }
                    log.kernelTrial?.append(contentsOf: lines)
                    if isDone { kernelsDone? += 1 }
                    noteMemory()
                    noteHeat()
                    save(soon: true)
                }
                self?.log.kernelTrial?.append("Done")
            } catch is CancellationError {
                self?.log.kernelTrial?.append("Stopped")
            } catch {
                self?.log.kernelTrial?.append("Failed: \(error)")
            }
            // What the timing itself asked of the kernels is not ordinary use.
            _ = takeKernelTimes()
            self?.kernelsDone = nil
            self?.kernelTask = nil
            self?.save()
        }
    }

    func stopKernelTrial() { kernelTask?.cancel() }

    // MARK: - On disk

    private nonisolated static let file = URL.applicationSupportDirectory.appending(path: "measurements.json")

    @concurrent private nonisolated static func read() async -> MeasurementLog? {
        try? JSONDecoder.project.decode(MeasurementLog.self, from: Data(contentsOf: file))
    }

    @concurrent private nonisolated static func write(_ log: MeasurementLog) async {
        do {
            try FileManager.default.createDirectory(at: .applicationSupportDirectory, withIntermediateDirectories: true)
            try JSONEncoder.project.encode(log).write(to: file, options: .atomic)
        } catch {
            Logger(subsystem: "com.taucad.revzero", category: "measure").error("Not kept: \(error, privacy: .public)")
        }
    }
}

/// Everything that was counted.
nonisolated struct MeasurementLog: Codable, Sendable {
    var version = MeasurementLog.currentVersion
    var since = Date.now
    var starts = 0
    /// Times the app ended while it was in use, as when it runs out of memory.
    var endings = 0
    var isInUse = false
    /// By kernel and by how much had to be made.
    var builds: [String: Tally] = [:]
    var pictures: [String: Pictures] = [:]
    /// Work of the graphics processor on pictures of the model.
    var room: [String: Tally] = [:]
    /// Waits of over 50 ms outside the room, by what the app had just begun.
    var waits: [String: Tally] = [:]
    /// What became of the room's refreshes. Those that the system left out are in none of them.
    var refreshes: [String: Int] = [:]
    var models: [String: Tally] = [:]
    var tokensPerSecond: [String: Tally] = [:]
    /// In megabytes.
    var mostMemory = 0.0
    var memoryWarnings = 0
    /// Seconds in each state while the app was in use.
    var heat: [String: Double] = [:]
    var trial: TrialLog?
    /// What an analysis took (`FieldTrial`), in lines of the report.
    var analysis: [String]?
    /// What the kernels for exact shapes took in ordinary use, and what the assistant asked of them.
    var kernels: [String: Tally] = [:]
    /// The examples built with both kernels (`KernelTiming`), in lines of the report.
    var kernelTrial: [String]?

    static var currentVersion: String {
        let info = Bundle.main.infoDictionary ?? [:]
        return "\(info["CFBundleShortVersionString"] as? String ?? "?") (\(info["CFBundleVersion"] as? String ?? "?"))"
    }
}

/// Times of one kind of work, in milliseconds. It keeps the newest few hundred, so it never grows.
nonisolated struct Tally: Codable, Sendable {
    private(set) var count = 0
    private(set) var failures = 0
    private(set) var longest = 0.0
    private var newest: [Double] = []

    mutating func add(_ milliseconds: Double) {
        let place = Int(timePlace(count: UInt64(count)))
        if place < newest.count { newest[place] = milliseconds } else { newest.append(milliseconds) }
        count += 1
        longest = max(longest, milliseconds)
    }

    mutating func fail() { failures += 1 }

    /// The time that so many in a hundred of the newest did not exceed.
    func time(coveringPercent percent: UInt8) -> Double? {
        let sorted = newest.sorted()
        return percentilePlace(count: UInt16(clamping: sorted.count), percent: percent).map { sorted[Int($0)] }
    }
}

/// Pictures that reached the screen while something moved on it.
nonisolated struct Pictures: Codable, Sendable {
    private(set) var count = 0
    private(set) var missed = 0
    /// Waits of over 50 ms, which anyone sees.
    private(set) var stutters = 0
    private(set) var longest = 0.0
    private(set) var seconds = 0.0

    /// Count a picture that came `gap` seconds after the one before, on a screen that shows `rate` a second.
    mutating func add(after gap: Double, rate: Int) {
        guard let wait = pictureWait(gap: gap, rate: Int64(rate)) else { return }
        count += 1
        missed += Int(wait.missed)
        if wait.stutters { stutters += 1 }
        longest = max(longest, gap)
        seconds += gap
    }

    var perSecond: Double { seconds > 0 ? Double(count) / seconds : 0 }
    /// Of the refreshes that could have shown a new picture.
    var missedShare: Double { count > 0 ? Double(missed) / Double(count + missed) : 0 }
}
