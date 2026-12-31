import RevZeroCore
import SwiftUI

/// Every number of a check: what it is, how far off it can be, whether it keeps to its limit, and what was assumed.
struct CheckFindings: View {
    let desk: CheckDesk
    @Environment(AppModel.self) private var app
    @State private var size = PresentationDetent.medium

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
                    if !outcome.found.isEmpty {
                        Section { ForEach(outcome.found, id: \.self) { Text($0).styled(.words) } }
                    }
                    if !outcome.assumed.isEmpty {
                        Section("Assumed") { ForEach(outcome.assumed, id: \.self) { Text($0).styled(.words) } }
                    }
                    #if os(macOS)
                    // A sheet on a Mac has no bar for it.
                    Section { reportButton }
                    #endif
                }
            }
            .formStyle(.grouped)
            .surface(.page)
            .titled("Results")
            #if os(iOS)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { reportButton } }
            #endif
            .closes { desk.showsFindings = false }
            .navigationDestination(item: Binding(get: { desk.openedReport }, set: { desk.openedReport = $0 })) { name in // NATIVE
                if let project = desk.document?.id { WrittenReportPage(project: project, name: name, isFirst: false) }
            }
        }
        .problemAlert()
        .presentationDetents([.medium, .large], selection: $size)
        #if os(macOS)
        .frame(minWidth: Theme.page.sheetWidth, minHeight: Theme.page.sheetHeight)
        #endif
        .onChange(of: desk.openedReport) { if $1 != nil { size = .large } }
    }

    @ViewBuilder private var reportButton: some View {
        if desk.isWriting { ProgressView().accessibilityLabel("Writing the report") } else {
            Button(desk.report == nil ? "Make a report" : "Open the report", action: report)
                .accessibilityHint("The numbers and pictures as a PDF to keep or to send")
        }
    }

    private func report() {
        Task {
            await desk.writeReport(in: app)
            if desk.showsFindings { desk.openedReport = desk.report }
        }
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
            if let limit = finding.limitWords, let verdict = finding.verdict { LimitLine(verdict: verdict, limit: limit) }
            if finding.range == nil { Text(finding.offWords.map { "Can be off by \($0)" } ?? "Nobody knows how far off it is").styled(.detail) }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Whether a number keeps to its limit.
struct LimitLine: View {
    let verdict: StudyMet
    /// `at most 10 MPa`
    let limit: String

    var body: some View {
        let isMet = verdict == .yes
        Label {
            Text("\(words) \(limit)").styled(.detail, isMet ? .usual : .problem)
        } icon: {
            // The symbol says the same as the words, so nothing rests on its colour.
            if isMet { Image(systemName: "checkmark").mark(beside: .detail) } else {
                Image(systemName: verdict == .no ? "xmark.octagon" : "questionmark.circle").warningSign(beside: .detail)
            }
        }
    }

    private var words: String {
        switch verdict {
        case .yes: "Keeps to the limit of"
        case .no: "Breaks the limit of"
        case .tooClose: "Too close to say, with a limit of"
        }
    }
}

private extension CheckFinding {
    /// `at most 10 MPa`
    var limitWords: String? {
        limit.map { "\($0.side == .below ? "at most" : "at least") \($0.value.formatted(.number.precision(.significantDigits(1...3)))) \(unit)" }
    }

    var offWords: String? { off?.formatted(.percent.precision(.fractionLength(0))) }
}

extension CheckOutcome {
    /// The core writes the words. The pictures have their scale and unit in them.
    /// `version` is the version of the project that it is of.
    func report(with pictures: [CheckPicture], version: String?) throws -> ReportDraft {
        let numbers = findings.map { finding in
            CheckedNumber(
                name: finding.name, amount: finding.amount, off: finding.range != nil ? "Within this range" : finding.offWords ?? "Nobody knows",
                limit: finding.limitWords.map { $0.prefix(1).uppercased() + $0.dropFirst() }, verdict: finding.verdict
            )
        }
        let words = checkReport(numbers: numbers, found: found, assumed: assumed, pictures: pictures.map { ReportPicture(file: $0.file.lastPathComponent, caption: $0.caption) }, of: ReportOf(version: version, record: answer.map { _ in StudyAnswer.file }))
        return ReportDraft(title: reportCaption(words: name), words: words, pictures: try pictures.map { .init(name: $0.file.lastPathComponent, data: try Data(contentsOf: $0.file)) }, files: try answer.map { [try $0.record(version: version)] } ?? [])
    }
}
