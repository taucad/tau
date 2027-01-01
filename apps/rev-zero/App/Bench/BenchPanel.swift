import RevZeroCore
import SwiftUI

/// The board on the desk: how it stands, what to look at before anything moves, and the switch that lets it.
struct BenchPanel: View {
    let desk: BenchDesk
    @Environment(\.isPanelBeside) private var isPanelBeside

    var body: some View {
        List { // NATIVE
            Section { BoardRow(desk: desk) }
            if let page = desk.page {
                Section("Wiring") { WiringRows(page: page) }
                Section {
                    ForEach(page.plugged, id: \.self) { Text($0).styled(.words) }
                    ConfirmRow(desk: desk)
                } header: {
                    Text("What is plugged where")
                }
                Section {
                    ForEach(page.sliders, id: \.value) { slider in
                        NumberRow(
                            title: nameWords(name: slider.name), value: desk.place(of: slider), unit: slider.unit, scale: slider.scale, step: nil,
                            set: { desk.slide(slider, to: $0) }, end: {}
                        )
                    }
                    MoveRow(desk: desk)
                } header: {
                    Text("Move")
                } footer: {
                    if let reason = page.noProgram { Text(reason).footnote() }
                }
            } else if let problem = desk.problem {
                Section("Wiring") { Text("The circuit cannot be read. \(problem)").styled(.words, .problem) }
            } else if desk.isReading {
                Section("Wiring") { Text("Reading the circuit").styled(.words, .back) }
            }
        }
        .surface(.page)
        #if os(macOS)
        .listStyle(.plain)
        #endif
        // Beside the model it lies on the same paper as the head above it. A list has a grey of the system's.
        .scrollContentBackground(isPanelBeside ? .hidden : .automatic)
        // It never scrolls away, and it is there before anything moves.
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if desk.shown.isLinked { BenchStop(desk: desk).padding(.horizontal, Theme.pad).padding(.vertical, 8) }
        }
        .animation(Theme.quick, value: desk.shown.isLinked)
        .onAppear(perform: desk.opens)
        .onDisappear(perform: desk.closes)
        .sheet(isPresented: Binding(get: { desk.isInstalling }, set: { if !$0, desk.isInstalling { desk.endInstall() } })) { InstallSheet(desk: desk) }
    }
}

/// Stops the board at once. As wide as there is room, so that a hand finds it without looking.
struct BenchStop: View {
    let desk: BenchDesk

    var body: some View {
        // CUSTOM: the system's button is only as wide as its word.
        Button(action: desk.stop) {
            Text("Stop")
                .styled(.action, desk.shown.showsStop ? .filled : .usual)
                .frame(maxWidth: .infinity, minHeight: Theme.row)
                .background(desk.shown.showsStop ? Theme.accent : Theme.fill, in: .capsule)
                // The fill lets through what scrolls beneath it.
                .background(Theme.canvas, in: .capsule)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .surface(.bar)
        .accessibilityLabel("Stop the board")
        .accessibilityHint("Everything that it moves stands still at once")
        .accessibilityInputLabels(["Stop", "Stop the board"])
        .accessibilitySortPriority(1)
    }
}

/// The same over the bar while another panel, or none, is open.
struct BenchStopOverBar: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        if let desk = app.document?.bench, desk.shown.showsStop, app.panel != .bench {
            BenchStop(desk: desk)
                .frame(maxWidth: Theme.barWidth)
                .padding(.horizontal, Theme.pad)
                .padding(.top, Theme.gap)
        }
    }
}

private struct BoardRow: View {
    let desk: BenchDesk
    @Environment(\.openURL) private var openURL

    var body: some View {
        let sign = desk.shown.sign
        HStack(spacing: Theme.gap) {
            Group {
                if sign.isBusy { ProgressView().controlSize(.small) } else if sign.isProblem { Image(systemName: sign.symbol).warningSign(beside: .name) } else { Image(systemName: sign.symbol).styled(.name) }
            }
            .frame(minWidth: Theme.chip)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(sign.words).styled(.name)
                if let more = sign.more { Text(more).styled(.detail) }
            }
        }
        .frame(minHeight: Theme.target)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Board")
        .accessibilityValue([sign.words, sign.more].compactMap(\.self).joined(separator: ". "))
        .onChange(of: sign) { AccessibilityNotification.Announcement(sign.words).post() }
        if sign == .bluetoothRefused {
            Button("Open Settings") { if let settings = Self.settings { openURL(settings) } }
        } else if sign.wantsInstall {
            Button(sign == .noBoard ? "Put Rev0 on a board" : "Install Rev0 again", action: desk.beginInstall)
        }
    }

    /// Where the person lets Rev0 use Bluetooth.
    private static var settings: URL? {
        #if os(iOS)
        URL(string: UIApplication.openSettingsURLString)
        #else
        URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Bluetooth")
        #endif
    }
}

private struct WiringRows: View {
    let page: BenchPage

    var body: some View {
        let sign = page.stands
        HStack(spacing: Theme.gap) {
            Group {
                if sign == .failed { Image(systemName: sign.symbol).warningSign(beside: .name) } else { Image(systemName: sign.symbol).styled(.name) }
            }
            .frame(minWidth: Theme.chip)
            .accessibilityHidden(true)
            Text(sign.verdict).styled(.name)
        }
        .frame(minHeight: Theme.target)
        .accessibilityElement(children: .combine)
        if let stands = page.asMeant, stands != .passed {
            VStack(alignment: .leading, spacing: 2) {
                if page.unlike.isEmpty { Text("The circuit says what is meant, and not what is plugged where.").styled(.words) }
                ForEach(page.unlike, id: \.self) { Text($0).styled(.words, .problem) }
                Text("Wired as meant: \(stands.words). Nothing moves until this passes.").styled(.detail)
            }
            .accessibilityElement(children: .combine)
        }
        ForEach(page.rules, id: \.rule) { rule in
            VStack(alignment: .leading, spacing: 2) {
                if rule.sentences.isEmpty { Text("Rev0 cannot say whether the rule “\(rule.rule.words)” holds.").styled(.words) }
                ForEach(rule.sentences, id: \.self) { Text($0).styled(.words, rule.stands == .failed ? .problem : .usual) }
                Text("\(rule.rule.words): \(rule.stands.words)\(rule.isSafety ? ". Nothing moves until this passes." : "")").styled(.detail)
            }
            .accessibilityElement(children: .combine)
        }
    }
}

private struct ConfirmRow: View {
    let desk: BenchDesk

    var body: some View {
        if desk.shown.isConfirmed {
            Label("The bench is like this", systemImage: "checkmark")
                .styled(.words, .back)
                .frame(minHeight: Theme.target)
                .accessibilityValue("Confirmed")
        } else {
            Button("The bench is like this", action: desk.confirm)
                .frame(minHeight: Theme.target)
                .accessibilityHint("Say so after you have held the list against what is on your desk")
        }
    }
}

private struct MoveRow: View {
    let desk: BenchDesk

    var body: some View {
        let shown = desk.shown
        Toggle(isOn: Binding(get: { shown.isAllowed }, set: { if $0 { desk.letItMove() } else { desk.stop() } })) { // NATIVE
            VStack(alignment: .leading, spacing: 2) {
                Text("Let it move").styled(.name)
                Text(shown.isAllowed ? "It goes where the slider is" : shown.needs?.words ?? "It will go to where the slider is").styled(.detail)
            }
        }
        .tint(Theme.switchOn)
        .frame(minHeight: Theme.target)
        .disabled(shown.needs != nil && !shown.isAllowed)
        .sensoryFeedback(.start, trigger: shown.sign) { $1 == .moves }
        .sensoryFeedback(.stop, trigger: shown.sign) { old, _ in old == .moves }
    }
}

// MARK: - Words

extension BenchSign {
    var symbol: String {
        switch self {
        case .bluetoothOff, .bluetoothRefused, .bluetoothMissing: "antenna.radiowaves.left.and.right.slash"
        case .noBoard, .looking, .lost: "cpu"
        case .stranger, .olderBoard, .olderApp, .otherKind, .programRefused: "exclamationmark.triangle"
        case .noProgram, .sending, .linked, .starting, .stopping: "cpu.fill"
        case .moves: "play.circle.fill"
        case .stoppedByItself: "pause.circle"
        }
    }

    var words: String {
        switch self {
        case .bluetoothOff: "Bluetooth is off"
        case .bluetoothRefused: "Rev0 may not use Bluetooth"
        case .bluetoothMissing: "This \(ThisDevice.name) has no Bluetooth"
        case .noBoard: "No board yet"
        case .looking: "Looking for your board"
        case .lost: "The link is gone"
        case .stranger: "This board belongs to another Rev0"
        case .olderBoard: "What is on the board is older than this app"
        case .olderApp: "This app is older than what is on the board"
        case .noProgram, .linked: "Linked"
        case .otherKind: "This is another kind of board"
        case .programRefused: "The board does not take this program"
        case .sending: "Sending the program"
        case .starting: "About to move"
        case .moves: "It may move"
        case .stopping: "Stopping"
        case .stoppedByItself: "It stopped by itself"
        }
    }

    /// What there is to do, or what it means.
    var more: String? {
        switch self {
        case .bluetoothOff: "Turn it on to reach a board."
        case .bluetoothRefused: "Allow it in Settings to reach a board."
        case .noBoard: "Rev0 can link to a Raspberry Pi Pico W."
        case .looking: "Plug it in and keep it near."
        case .lost: "The board stops when it hears nothing. Rev0 looks for it again."
        case .stranger, .olderBoard: "Install Rev0 on it again to use it here."
        case .olderApp: "Update Rev0 to use this board."
        case .noProgram: "This circuit has nothing for it to do."
        case .otherKind: "The circuit was made for a different one."
        case .linked: "Nothing moves until you say so."
        case .stoppedByItself: "It did not hear from Rev0 in time. Look at the bench before you let it move again."
        case .bluetoothMissing, .programRefused, .sending, .starting, .moves, .stopping: nil
        }
    }

    var isProblem: Bool {
        switch self {
        case .bluetoothOff, .bluetoothRefused, .bluetoothMissing, .stranger, .olderBoard, .olderApp, .otherKind, .programRefused: true
        default: false
        }
    }

    fileprivate var isBusy: Bool { [.looking, .sending, .starting, .stopping].contains(self) }
    fileprivate var wantsInstall: Bool { [.noBoard, .looking, .lost, .stranger, .olderBoard].contains(self) }
}

extension BenchNeeds {
    var words: String {
        switch self {
        case .circuit: "The circuit is being read"
        case .safety: "A rule of safety does not pass"
        case .safetyKnown: "Rev0 cannot say that a rule of safety passes"
        case .meant: "It is not wired as the circuit says it should be"
        case .meantKnown: "Rev0 cannot say that it is wired as meant"
        case .board: "No board is linked"
        case .sameKind: "The circuit is for another kind of board"
        case .program: "The board does not have the program yet"
        case .confirmed: "First hold the list against your bench"
        }
    }
}

private extension Stands {
    var symbol: String {
        switch self {
        case .passed: "checkmark.circle"
        case .failed: "xmark.octagon"
        case .notKnown: "questionmark.circle"
        }
    }

    var words: String {
        switch self {
        case .passed: "passes"
        case .failed: "does not pass"
        case .notKnown: "not known"
        }
    }

    var verdict: String {
        switch self {
        case .passed: "Every rule passes"
        case .failed: "Something is wrong"
        case .notKnown: "Not everything is known"
        }
    }
}

private extension Rule {
    var words: String {
        switch self {
        case .oneDriver: "One driver"
        case .fed: "Fed"
        case .driven: "Driven"
        case .leftAlone: "Left alone"
        case .rightWay: "Right way round"
        case .levelsKnown: "Levels known"
        case .seated: "Seated"
        case .unarmedHeld: "Held while nothing moves"
        case .pinCurrent: "Pin current"
        case .logicSupply: "Logic supply"
        case .oneGround: "One ground"
        case .survives: "Nothing breaks"
        case .lowVoltage: "Low voltage"
        }
    }
}

extension BenchDesk {
    /// For the assistant, which may set a value while the person lets the board move, and stop it.
    var inWords: String {
        let board = "The board: \([shown.sign.words, shown.sign.more].compactMap(\.self).joined(separator: ". "))"
        let firmware = shown.isLinked ? "What is on the board fits this app." : Self.hasFirmware ? "This app has what goes on a board." : "This build of the app has nothing to put on a board."
        let wiring = page.map { page in
            let words = page.unlike + page.rules.flatMap { $0.sentences.isEmpty ? ["Nobody can say whether the rule “\($0.rule.words)” holds."] : $0.sentences }
            let safety = page.rules.filter(\.isSafety).map(\.rule.words)
            let unmet = safety.isEmpty ? "" : " Rules of safety among them: \(safety.joined(separator: ", "))."
            return "The wiring: \(page.stands.verdict). \(words.joined(separator: " "))\(unmet)"
        } ?? problem.map { "The circuit cannot be read. \($0)" }
        let list = shown.isConfirmed ? "They have confirmed that the bench is like the list of what is plugged where." : "They have not confirmed the list of what is plugged where."
        let needs = shown.needs.map { "What is needed first: \($0.words)." } ?? "Nothing is missing but their word."
        let moves = shown.isAllowed ? "They let it move now." : "It may not move now. \(needs)"
        let values = page.flatMap { page -> String? in
            guard !page.sliders.isEmpty else { return page.noProgram }
            let all = page.sliders.map { slider in
                "\(slider.name) is at \(writtenNumber(number: place(of: slider))), from \(writtenNumber(number: slider.scale.least)) to \(writtenNumber(number: slider.scale.most))"
            }
            return "Its values: \(all.joined(separator: "; "))."
        }
        let last = "Only they can install Rev0 on a board, confirm the list and let it move. You can set a value while they let it move, and stop it at any time."
        return [board, firmware, wiring, list, moves, values, last].compactMap(\.self).joined(separator: "\n")
    }
}
