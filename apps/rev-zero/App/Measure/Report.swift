import Foundation
import RevZeroCore

/// What was measured, as text to share. It is for whoever works on the app, so it names the kernels.
struct Report {
    let log: MeasurementLog

    var text: String {
        var sections = [heading]
        if !log.builds.isEmpty {
            sections.append((["Builds, in ms: times, usual, slowest in 20, longest"] + rows(log.builds)).joined(separator: "\n"))
        }
        if !log.kernels.isEmpty {
            sections.append((["Kernels for exact shapes, in ms: times, usual, slowest in 20, longest"] + rows(log.kernels)).joined(separator: "\n"))
        }
        if !log.pictures.isEmpty {
            let lines = log.pictures.sorted { $0.key < $1.key }.map { name, pictures in
                "\(name): \(pictures.count) shown, \(Self.one(pictures.perSecond)) a second, \(Self.one(pictures.missedShare * 100)) % of refreshes missed, "
                    + "\(pictures.stutters) waits over 50 ms, longest \(Self.whole(pictures.longest * 1_000)) ms"
            }
            sections.append((["Pictures while something moved"] + lines).joined(separator: "\n"))
        }
        if !log.waits.isEmpty {
            sections.append((["Waits over 50 ms outside the room, after, in ms: times, usual, slowest in 20, longest"] + rows(log.waits)).joined(separator: "\n"))
        }
        if !log.room.isEmpty {
            sections.append((["Work on a picture, in ms: pictures, usual, slowest in 20, longest"] + rows(log.room)).joined(separator: "\n"))
        }
        if !log.refreshes.isEmpty {
            let lines = log.refreshes.sorted { $0.value > $1.value }.map { "\($0.key): \($0.value)" }
            sections.append((["Refreshes of the room"] + lines).joined(separator: "\n"))
        }
        if !log.models.isEmpty {
            let speeds = log.tokensPerSecond.sorted { $0.key < $1.key }.compactMap { name, tally in
                tally.time(coveringPercent: 50).map { "\(name): \(Self.one($0)) tokens a second" }
            }
            sections.append((["Models on the device, in ms: times, usual, slowest in 20, longest"] + rows(log.models) + speeds).joined(separator: "\n"))
        }
        if let trial = log.trial, !trial.rows.isEmpty { sections.append(examples(trial)) }
        if let lines = log.kernelTrial, !lines.isEmpty {
            sections.append((["Both kernels on the examples, in ms. Each starts from nothing"] + lines).joined(separator: "\n"))
        }
        if let analysis = log.analysis, !analysis.isEmpty { sections.append((["An analysis"] + analysis).joined(separator: "\n")) }
        return sections.joined(separator: "\n\n")
    }

    private var heading: String {
        let process = ProcessInfo.processInfo
        let heat = ["cool", "warm", "hot", "too hot"].compactMap { state in
            log.heat[state].map { "\(state) \(Self.one($0 / 60)) min" }
        }
        return """
        Rev0 speed report
        \(Self.model), \(Host.system), \(process.activeProcessorCount) cores, \
        \(Self.whole(Double(process.physicalMemory) / 1_073_741_824)) GB, low power mode \(process.isLowPowerModeEnabled ? "on" : "off")
        Rev0 \(log.version), since \(log.since.formatted(.iso8601))
        Started \(log.starts) times, ended while in use \(log.endings) times
        Most memory \(Self.whole(log.mostMemory)) MB, \(log.memoryWarnings) memory warnings, \(EngineHost.available / 1_048_576) MB still free now
        Heat: \(heat.isEmpty ? "nothing yet" : heat.joined(separator: ", "))
        """
    }

    private func rows(_ tallies: [String: Tally]) -> [String] {
        tallies.sorted { $0.key < $1.key }.map { name, tally in
            guard tally.count > 0 else { return "\(name): \(tally.failures) failed" }
            let times = [tally.time(coveringPercent: 50), tally.time(coveringPercent: 95), tally.longest].map { $0.map(Self.one) ?? "-" }
            return "\(name): \(tally.count), \(times.joined(separator: ", "))" + (tally.failures > 0 ? ", \(tally.failures) failed" : "")
        }
    }

    private func examples(_ trial: TrialLog) -> String {
        let title = "Examples, in ms: made, one slider moved, opened again; triangles; memory. "
            + "\(trial.rows.count) of \(Trial.count), \(trial.heatBefore) at the start, \(trial.heatAfter ?? "stopped") at the end"
        return ([title] + trial.rows.map { row in
            let times = [row.first, row.change, row.again].map { $0.map(Self.one) ?? "-" }.joined(separator: ", ")
            let end = row.problem.map { "; failed: \($0)" } ?? ""
            return "\(row.example) (\(row.kernel)): \(times); \(row.triangles); \(row.memory.map(Self.whole) ?? "-") MB\(end)"
        }).joined(separator: "\n")
    }

    /// Such as `iPhone15,2`. The system gives every iPhone the same name otherwise.
    static var model: String {
        #if targetEnvironment(simulator)
        "Simulator"
        #else
        var system = utsname()
        uname(&system)
        return withUnsafeBytes(of: system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        #endif
    }

    /// The same digits wherever the phone is from.
    nonisolated static func one(_ value: Double) -> String { number(value, digits: 1) }
    nonisolated static func whole(_ value: Double) -> String { number(value, digits: 0) }
    private nonisolated static func number(_ value: Double, digits: Int) -> String {
        value.formatted(.number.precision(.fractionLength(digits)).grouping(.never).locale(Locale(identifier: "en_US_POSIX")))
    }
}
