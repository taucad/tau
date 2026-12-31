import RevZeroCore
import SwiftUI

/// Every check of a project in one place, by part: how it stands, its number and limit, how sure that is, and when it ran.
struct ChecksPage: View {
    @Bindable var desk: ChecksDesk
    @State private var isShort = false

    var body: some View {
        NavigationStack(path: $desk.path) {
            List { // NATIVE
                if !isEmpty { summary }
                ForEach(groups) { group in
                    Section {
                        let tests = isShort ? group.tests.filter { needsALook(state: $0.state) } : group.tests
                        // A fit is in the lists of both its parts.
                        ForEach(tests, id: \.test.id) { TestRow(desk: desk, test: $0) }
                        if group.tests.isEmpty { Text("No checks yet").styled(.words, .back).frame(minHeight: Theme.target) }
                    } header: {
                        header(group)
                    }
                }
                // They have nothing to pass, so the short list has no room for them.
                if !isShort, !desk.questions.isEmpty {
                    Section("Answers") { ForEach(desk.questions, id: \.test.id) { TestRow(desk: desk, test: $0) } }
                }
                if desk.opened?.names != nil {
                    Button("Show all checks", systemImage: "list.bullet") { withAnimation(Theme.quick) { desk.showAll() } }.frame(minHeight: Theme.target)
                }
            }
            .page("Checks")
            .overlay {
                if isEmpty {
                    ContentUnavailableView("No checks yet", systemImage: CheckRow.symbol, description: Text("Say what the model has to withstand, such as “it has to hold 20 kg”.")) // NATIVE
                }
            }
            .toolbar {
                if canShorten {
                    ToolbarItem(placement: .primaryAction) {
                        Toggle("Only what does not pass", systemImage: "line.3.horizontal.decrease", isOn: $isShort) // NATIVE: filled while it is on
                    }
                }
            }
            .closes(desk.close)
            .navigationDestination(for: ChecksDesk.Step.self) { step in // NATIVE
                switch step {
                case .test(let id): TestPage(desk: desk, id: id)
                case .report(let name): if let project = desk.document?.id { WrittenReportPage(project: project, name: name, isFirst: false) }
                }
            }
        }
        .problemAlert()
        #if os(macOS)
        .frame(minWidth: Theme.page.sheetWidth, minHeight: Theme.page.sheetHeight)
        #endif
    }

    private var isEmpty: Bool { desk.answer.map { $0.list.parts.isEmpty && $0.list.questions.isEmpty } == true }

    /// One part, or all of them.
    private var chosen: [ChecksDesk.Group] {
        guard let first = desk.opened?.names?.first else { return desk.groups }
        return desk.groups.filter { $0.names.contains(first) }
    }

    private var groups: [ChecksDesk.Group] {
        isShort ? chosen.filter { $0.tests.isEmpty || $0.tests.contains { needsALook(state: $0.state) } } : chosen
    }

    private var canShorten: Bool {
        let tests = chosen.flatMap(\.tests)
        return isShort || tests.contains { needsALook(state: $0.state) } && tests.contains { !needsALook(state: $0.state) }
    }

    private var count: TestCount { ChecksDesk.count(chosen.flatMap(\.tests), bare: chosen.reduce(0) { $0 + $1.bare }) }
    /// A check that several parts have runs once.
    private var due: [String] { Set((chosen.flatMap(\.tests) + desk.questions).filter { desk.doings(of: $0).run != nil }.map(\.test.id)).sorted() }

    @ViewBuilder private var summary: some View {
        Section {
            HStack(spacing: Theme.gap) {
                CheckMarkSign(sign: partSign(count: count, isCurrent: desk.isCurrent), role: .title)
                VStack(alignment: .leading, spacing: 2) {
                    Text(checksSaid(count: count, isCurrent: desk.isCurrent).words).styled(.title)
                    if desk.isCurrent, let open = count.openWords { Text(open.prefix(1).uppercased() + open.dropFirst()).styled(.detail) }
                }
            }
            .frame(minHeight: Theme.target)
            .accessibilityElement(children: .combine)
            if !due.isEmpty {
                Button(due.count == 1 ? "Run the check that is due" : "Run the \(due.count) checks that are due", systemImage: "play") { desk.run(due) }
                    .frame(minHeight: Theme.target)
            }
        } footer: {
            Text("Estimates worked out on this device. They do not replace a test of the real thing.")
        }
    }

    private func header(_ group: ChecksDesk.Group) -> some View {
        HStack {
            Text(group.title)
            Spacer()
            CheckMarkSign(sign: partSign(count: group.count, isCurrent: desk.isCurrent), role: .detail)
        }
        .textCase(nil)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

/// One check. A tap opens its numbers, and a long hold what can be done with it.
private struct TestRow: View {
    let desk: ChecksDesk
    let test: ListedTest
    @ScaledMetric private var signWidth = 26.0

    var body: some View {
        NavigationLink(value: ChecksDesk.Step.test(test.test.id)) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                CheckMarkSign(sign: desk.sign(of: test, isCurrent: desk.isCurrent)).frame(width: signWidth)
                VStack(alignment: .leading, spacing: 2) {
                    Text(test.test.title).styled(.name)
                    if let sentence { Text(sentence).styled(.detail) }
                    if let sure = test.result?.sure { Text(sure).styled(.detail) }
                }
                Spacer(minLength: 0)
                if desk.isRunning(test) || desk.busy == test.test.id { ProgressView().accessibilityLabel(desk.isRunning(test) ? "Running" : "One moment") }
            }
            .frame(minHeight: Theme.target)
        }
        .accessibilityElement(children: .combine)
        #if DEBUG && os(iOS)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { DemoHold.places[test.test.title] = $0 }
        #endif
        .holdMenu { TestActions(desk: desk, test: test) }
    }

    /// A result that no longer stands is said as one. One that passes without numbers would only repeat the title, and its own
    /// page has the words.
    private var sentence: String? {
        let state = desk.sign(of: test, isCurrent: true)
        if state == .passes, test.result?.numbers.isEmpty == true { return nil }
        guard let result = test.result, state != .setAside else { return state?.words ?? "Answered" }
        return state == .outdated ? "Out of date. Before the change: \(result.words)" : result.words
    }
}

/// What can be done with a check, in its menu and on its page.
private struct TestActions: View {
    let desk: ChecksDesk
    let test: ListedTest
    @Environment(AppModel.self) private var app

    var body: some View {
        let doings = desk.doings(of: test), id = test.test.id
        // The room has a picture of its own of the model.
        if doings.show, !app.isInRoom { Button("Show on the model", systemImage: "cube") { desk.show(id, in: app) }.disabled(desk.busy != nil) }
        if doings.share { Button("Share", systemImage: "square.and.arrow.up") { desk.share(test, in: app) }.disabled(desk.busy != nil) }
        if let run = doings.run { Button(run == .again ? "Run again" : "Run", systemImage: run == .again ? "arrow.clockwise" : "play") { desk.run([id]) } }
        if doings.stop { Button("Stop", systemImage: "stop") { desk.stop(id) } }
        if doings.setAside { Button("Set aside", systemImage: "minus.circle") { desk.setAside(id, true, in: app) } }
        if doings.takeIn { Button("Take in again", systemImage: "plus.circle") { desk.setAside(id, false, in: app) } }
    }
}

/// The numbers of one check, each with its limit and how far off it can be.
private struct TestPage: View {
    let desk: ChecksDesk
    let id: String

    var body: some View {
        // It is looked up, so that the page follows a run.
        if let test = desk.test(id) {
            let sign = desk.sign(of: test, isCurrent: desk.isCurrent)
            Form { // NATIVE
                Section {
                    HStack(spacing: Theme.gap) {
                        CheckMarkSign(sign: sign, role: .heading).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(sign?.words ?? "Answer").styled(.heading)
                            if let result = test.result { Text(result.words).styled(.words, sign == .outdated ? .back : .usual) }
                        }
                        Spacer(minLength: 0)
                        if desk.isRunning(test) || desk.busy == id { ProgressView().accessibilityLabel(desk.isRunning(test) ? "Running" : "One moment") }
                    }
                    .accessibilityElement(children: .combine)
                } footer: {
                    if let note = note(sign) { Text(note) }
                }
                if let result = test.result {
                    if !result.numbers.isEmpty {
                        Section(sign == .outdated ? "Numbers from before the change" : "Numbers") {
                            ForEach(result.numbers.indices, id: \.self) { TestNumberRow(number: result.numbers[$0]) }
                        }
                    }
                    Section {
                        LabeledContent("Ran", value: result.ran.formatted(date: .abbreviated, time: .shortened))
                        LabeledContent("Took", value: Duration.milliseconds(result.tookMilliseconds).formatted(.units(allowed: [.minutes, .seconds, .milliseconds], width: .wide, maximumUnitCount: 1)))
                    } footer: {
                        Text("An estimate worked out on this device. It does not replace a test of the real thing.")
                    }
                }
                Section { TestActions(desk: desk, test: test) }
            }
            .page(test.test.title, isFirst: false)
        } else {
            ContentUnavailableView("This check is gone", systemImage: CheckRow.symbol, description: Text("The model no longer has what it was about.")) // NATIVE
        }
    }

    private func note(_ sign: CheckSign?) -> String? {
        switch sign {
        case nil: "It has no limit, so there is nothing to pass and no count has it. Say how much is allowed to make it a check."
        case .outdated: "Something that this check reads has changed since. Run it again to know how the model does now."
        case .unclear: "The limit lies within how far off the number can be, or nobody knows how far off it is. Running it again would say the same."
        case .setAside: "You left this check out, so the part is not called complete."
        case .beyond: "Rev0 cannot tell this from the model. Ask somebody who can before you make the part."
        default: nil
        }
    }
}

private struct TestNumberRow: View {
    let number: TestNumber

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            LabeledContent { // NATIVE
                Text(number.amount).styled(.count)
            } label: {
                Text(number.name).styled(.words)
            }
            if let verdict = number.verdict, let limit = number.limitWords { LimitLine(verdict: verdict, limit: limit) }
            Text(number.sure).styled(.detail)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Words

private extension TestResult {
    var ran: Date { Date(timeIntervalSince1970: TimeInterval(when)) }

    /// The first number stands for the check in its row.
    var sure: String {
        [numbers.first?.sure, ran.formatted(.relative(presentation: .named))].compactMap(\.self).joined(separator: " · ")
    }
}

private extension TestNumber {
    var amount: String { Self.words(value, unit) }

    private static func words(_ value: Double, _ unit: String) -> String {
        let number = value.formatted(.number.precision(.significantDigits(1...3)))
        return unit.isEmpty ? number : "\(number) \(unit)"
    }

    /// `at most 40 MPa`
    var limitWords: String? { limit.map { "\($0.side == .below ? "at most" : "at least") \(Self.words($0.value, unit))" } }

    /// Between which two the true number is. One side alone can be known.
    var sure: String {
        switch (least, most) {
        case (let least?, let most?) where Self.words(least, unit) == Self.words(most, unit): "Right to every digit shown"
        case (let least?, let most?): "Between \(Self.words(least, "")) and \(Self.words(most, unit))"
        case (let least?, nil): "At least \(Self.words(least, unit))"
        case (nil, let most?): "At most \(Self.words(most, unit))"
        case (nil, nil): "Nobody knows how far off it is"
        }
    }

    var verdict: StudyMet? {
        limit.map { within(least: least ?? -.infinity, most: most ?? .infinity, side: $0.side, limit: $0.value) }
    }
}

extension ListedTest {
    /// A result without colours, in the words of every other report. `answer` is there when a study was asked.
    func report(_ answer: StudyAnswer?, version: String?) throws -> ReportDraft {
        let numbers = (result?.numbers ?? []).map { number in
            CheckedNumber(
                name: number.name, amount: number.amount, off: number.sure,
                limit: number.limitWords.map { $0.prefix(1).uppercased() + $0.dropFirst() }, verdict: number.verdict
            )
        }
        let words = checkReport(numbers: numbers, found: result?.found ?? [], assumed: result?.assumed ?? [], pictures: [], of: ReportOf(version: version, record: answer.map { _ in StudyAnswer.file }))
        return ReportDraft(title: reportCaption(words: test.title), words: words, files: try answer.map { [try $0.record(version: version)] } ?? [])
    }
}
