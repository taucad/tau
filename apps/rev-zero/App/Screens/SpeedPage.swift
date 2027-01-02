import SwiftUI

/// How fast Rev0 is on this device, and a report of it to share.
struct SpeedPage: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        let measurements = app.measurements
        let log = measurements.log
        Form { // NATIVE
            Section {
                LabeledContent("Changes made", value: "\(log.builds.values.reduce(0) { $0 + $1.count })")
                if let smooth { LabeledContent("Pictures on time", value: smooth.formatted(.percent.precision(.fractionLength(1)))) }
                LabeledContent("Most memory", value: Measurement(value: log.mostMemory, unit: UnitInformationStorage.mebibytes).formatted(.byteCount(style: .memory)))
                LabeledContent("Heat", value: Measurements.name(of: ProcessInfo.processInfo.thermalState).capitalized)
            } header: {
                Text("So far")
            } footer: {
                Text("Since \(log.since.formatted(date: .abbreviated, time: .shortened)).").footnote()
            }
            Section {
                if let trial = measurements.trial {
                    ProgressView(value: Double(trial.done), total: Double(Trial.count)) { // NATIVE
                        Text("Example \(min(trial.done + 1, Trial.count)) of \(Trial.count)").monospacedDigit()
                    }
                    Button("Stop") { measurements.stopTrial() }
                } else if let renderer = app.renderer {
                    Button("Time every example") { measurements.startTrial(renderer: renderer) }.disabled(measurements.isTiming)
                }
            } footer: {
                Text(trialNote(log.trial)).footnote()
            }
            Section {
                if let done = measurements.kernelsDone {
                    let count = KernelTiming.examples.count
                    ProgressView(value: Double(done), total: Double(count)) { // NATIVE
                        Text("Example \(min(done + 1, count)) of \(count)").monospacedDigit()
                    }
                    Button("Stop") { measurements.stopKernelTrial() }
                } else {
                    Button("Compare both kernels") { measurements.startKernelTrial() }.disabled(measurements.isTiming)
                }
            } footer: {
                Text(kernelNote(log.kernelTrial)).footnote()
            }
            Section {
                if measurements.fieldTask != nil {
                    LabeledContent("Timing an analysis") { Wheel() } // NATIVE
                    Button("Stop") { measurements.stopFieldTrial() }
                } else if let renderer = app.renderer {
                    Button("Time an analysis") { measurements.startFieldTrial(renderer: renderer) }.disabled(measurements.isTiming)
                }
            } footer: {
                Text(analysisNote).footnote()
            }
            Section {
                // NATIVE: the system's own sheet, so it can go to any app.
                ShareLink("Share report", item: Report(log: log).text)
                    .disabled(isTiming)
                NavigationLink("Read report") { ReportPage() }
            } footer: {
                Text("It holds times and sizes, and nothing you said or made. It leaves this device only when you share it.").footnote()
            }
            Section {
                Button("Start again") { measurements.startAgain() }.disabled(isTiming)
            } footer: {
                Text("Forgets these figures and counts from now.").footnote()
            }
        }
        .onAppear { measurements.noteHeat() }
        // A long run, and nobody touches the screen meanwhile.
        .onChange(of: isTiming, initial: true) { Host.isKeptAwake = $1 }
        .onDisappear { Host.isKeptAwake = false }
    }

    private var isTiming: Bool { app.measurements.isTiming }

    private func kernelNote(_ lines: [String]?) -> String {
        guard app.measurements.kernelsDone == nil, let end = lines?.last else {
            return "Builds each exact example in both ways, one step at a time, and takes several minutes. Keep Rev0 open."
        }
        return switch end {
        case "Done": "Done. The report has the times."
        case "Stopped": "Stopped. The report has the times so far."
        case KernelTiming.closed: "Rev0 closed by itself before the end. The report has the times until then."
        default: "It did not work. The report says why."
        }
    }

    private var analysisNote: String {
        guard app.measurements.fieldTask == nil, let lines = app.measurements.log.analysis, !lines.isEmpty else {
            return "Works out how far a bracket bends, again and again for about a minute. Keep Rev0 open."
        }
        return lines.contains { $0.hasPrefix("Failed") } ? "It did not work. The report says why." : "Done. The report has the times."
    }

    /// `nil` before anything moved.
    private var smooth: Double? {
        let all = app.measurements.log.pictures.values
        let (shown, missed) = all.reduce((0, 0)) { ($0.0 + $1.count, $0.1 + $1.missed) }
        return shown > 0 ? Double(shown) / Double(shown + missed) : nil
    }

    private func trialNote(_ trial: TrialLog?) -> String {
        guard app.measurements.trial == nil, let trial, !trial.rows.isEmpty else {
            return "Builds each example once, which can take a few minutes. Keep Rev0 open."
        }
        let failed = trial.rows.count { $0.problem != nil }
        let end = failed > 0 ? " \(failed) could not be built." : ""
        return "Timed \(trial.rows.count) of \(Trial.count). The report has the times.\(end)"
    }
}

/// The report as it would be shared.
private struct ReportPage: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        ScrollView {
            Text(Report(log: app.measurements.log).text)
                .styled(.detail)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(Theme.pad)
        }
        .background(Theme.canvas)
        .navigationTitle("Report")
        .navigationBarTitleDisplayMode(.inline)
    }
}
