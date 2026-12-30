import RevZeroCore
import SwiftUI

/// Every number of a check: what it is, how far off it can be, whether it keeps to its limit, and what was assumed.
struct CheckFindings: View {
    let desk: CheckDesk

    var body: some View {
        NavigationStack {
            Form { // NATIVE
                if let outcome = desk.outcome {
                    if !desk.fields.isEmpty {
                        Section { CheckPicturesRow(desk: desk) }
                            .listRowInsets(EdgeInsets())
                            .listRowBackground(Color.clear)
                    }
                    Section {
                        ForEach(outcome.findings.indices, id: \.self) { FindingRow(finding: outcome.findings[$0]) }
                    } header: {
                        Text(outcome.name)
                    } footer: {
                        Text("An estimate worked out on this device. It does not replace a test of the real thing.")
                    }
                    if !outcome.assumed.isEmpty {
                        Section("Assumed") { ForEach(outcome.assumed, id: \.self) { Text($0).styled(.words) } }
                    }
                }
            }
            .formStyle(.grouped)
            .surface(.page)
            .navigationTitle("Results")
            .navigationBarTitleDisplayMode(.inline)
            .closes { desk.showsFindings = false }
        }
        .presentationDetents([.medium, .large])
        #if os(macOS)
        .frame(minWidth: 520, minHeight: 560)
        #endif
    }
}

private struct FindingRow: View {
    let finding: CheckFinding

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            LabeledContent { // NATIVE
                Text(finding.amount).styled(.count)
            } label: {
                Text(finding.name).styled(.words)
            }
            if let limit = finding.limit, let verdict = finding.verdict {
                let isMet = verdict == .yes
                Label {
                    Text("\(words(verdict)) \(limit.side == .below ? "at most" : "at least") \(number(limit.value)) \(finding.unit)")
                        .styled(.detail, isMet ? .usual : .problem)
                } icon: {
                    // The symbol says the same as the words, so nothing rests on its colour.
                    if isMet { Image(systemName: "checkmark").mark(beside: .detail) } else {
                        Image(systemName: verdict == .no ? "xmark.octagon" : "questionmark.circle").warningSign(beside: .detail)
                    }
                }
            }
            if finding.range == nil { Text(finding.off.map { "Can be off by \($0.formatted(.percent.precision(.fractionLength(0))))" } ?? "Nobody knows how far off it is").styled(.detail) }
        }
        .accessibilityElement(children: .combine)
    }

    private func words(_ verdict: StudyMet) -> String {
        switch verdict {
        case .yes: "Keeps to the limit of"
        case .no: "Breaks the limit of"
        case .tooClose: "Too close to say, with a limit of"
        }
    }

    private func number(_ value: Double) -> String { value.formatted(.number.precision(.significantDigits(1...3))) }
}
