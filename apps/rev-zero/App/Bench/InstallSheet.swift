import RevZeroCore
import SwiftUI
import UniformTypeIdentifiers

/// Puts Rev0 on a board, in three steps with one picture each. Then it waits until the board speaks.
struct InstallSheet: View {
    let desk: BenchDesk
    @Environment(AppModel.self) private var app
    @AccessibilityFocusState private var isAtTitle: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: Theme.pad) {
                    let step = desk.shown.install
                    if let place = step.place { Text("Step \(place) of 3").styled(.detail) }
                    picture(of: step)
                    Text(step.title).styled(.title).multilineTextAlignment(.center)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityFocused($isAtTitle)
                    ForEach(step.words, id: \.self) { Text($0).styled(.words).multilineTextAlignment(.center) }
                }
                .frame(maxWidth: Theme.barWidth)
                .frame(maxWidth: .infinity)
                .padding(Theme.pad)
            }
            .surface(.page)
            .background(Theme.canvas)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                // In large text the words scroll beneath them.
                buttons.padding(Theme.pad).frame(maxWidth: Theme.barWidth).frame(maxWidth: .infinity).background(Theme.canvas)
            }
            .titled("Rev0 on a board")
            .closes(desk.endInstall)
        }
        #if os(macOS)
        .frame(width: 460, height: 520)
        .task(id: desk.handedOver) { if let file = desk.handedOver { await save(file) } }
        #else
        .sheet(isPresented: Binding(get: { desk.handedOver != nil }, set: { if !$0, desk.handedOver != nil { desk.handed(isCopied: false) } })) {
            if let file = desk.handedOver { DrivePicker(file: file, done: desk.handed).ignoresSafeArea() }
        }
        #endif
        .onChange(of: desk.shown.install) { isAtTitle = true }
        .problemAlert()
        .preferredColorScheme(app.appearance.scheme)
        .animation(Theme.quick, value: desk.shown.install)
    }

    private func picture(of step: BenchInstallStep) -> some View {
        Image(systemName: step.symbol)
            .placeholder(in: 160)
            .symbolRenderingMode(.hierarchical)
            .frame(width: 160, height: 160)
            .accessibilityHidden(true)
    }

    @ViewBuilder private var buttons: some View {
        VStack(spacing: 8) {
            switch desk.shown.install {
            case .supplyOut:
                main("The red wire is out", desk.nextStep)
            case .holdAndPlug:
                main("It is plugged in", desk.nextStep)
                Button("Back", action: desk.stepBack).frame(minHeight: Theme.target)
            case .choose:
                main("Choose the drive", desk.chooseDrive)
                Button("Back", action: desk.stepBack).frame(minHeight: Theme.target)
            case .waiting: ProgressView().frame(minHeight: Theme.target).accessibilityLabel("Waiting for the board")
            case .didNotStart: main("Start again", desk.beginInstall)
            case .installed, .notInBuild: main("Done", desk.endInstall)
            }
        }
    }

    private func main(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).frame(maxWidth: .infinity, minHeight: Theme.target) }
            .buttonStyle(.borderedProminent) // NATIVE
            .tint(Theme.accent)
            .foregroundStyle(Theme.onAccent)
    }

    #if os(macOS)
    /// The drive that the board shows is one of the places in the system's own panel.
    private func save(_ file: URL) async {
        let panel = NSSavePanel() // NATIVE
        panel.nameFieldStringValue = file.lastPathComponent
        panel.prompt = "Copy"
        panel.message = "Choose the drive RPI-RP2."
        if let type = UTType(filenameExtension: "uf2") { panel.allowedContentTypes = [type] }
        guard await panel.begin() == .OK, let place = panel.url else { return desk.handed(isCopied: false) }
        // Written in place: a copy beside it that is then renamed is not what the board takes. The drive is gone with the last
        // block, so an error says nothing, and the board does.
        await Self.copy(file, to: place)
        desk.handed(isCopied: true)
    }

    @concurrent private nonisolated static func copy(_ file: URL, to place: URL) async {
        try? Data(contentsOf: file).write(to: place)
    }
    #endif
}

#if os(iOS)
/// The system's own picker, which shows the drive of a board among its places.
// NATIVE: UIDocumentPickerViewController. SwiftUI's exporter does not say which file it copies when the drive goes away.
private struct DrivePicker: UIViewControllerRepresentable {
    let file: URL
    /// Whether something was copied, once.
    let done: (Bool) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIDocumentPickerViewController, context: Context) {}

    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        private let done: (Bool) -> Void
        init(done: @escaping (Bool) -> Void) { self.done = done }

        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { done(!urls.isEmpty) }

        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { done(false) }
    }
}
#endif

private extension BenchInstallStep {
    var place: Int? {
        switch self {
        case .supplyOut: 1
        case .holdAndPlug: 2
        case .choose: 3
        case .notInBuild, .waiting, .installed, .didNotStart: nil
        }
    }

    var symbol: String {
        switch self {
        case .notInBuild: "shippingbox"
        case .supplyOut: "cable.connector.slash"
        case .holdAndPlug: "hand.tap"
        case .choose: "externaldrive.badge.plus"
        case .waiting: "antenna.radiowaves.left.and.right"
        case .installed: "checkmark.circle"
        case .didNotStart: "arrow.counterclockwise"
        }
    }

    var title: String {
        switch self {
        case .notInBuild: "Not in this build of Rev0"
        case .supplyOut: "Take the servo’s supply wire out"
        case .holdAndPlug: "Hold the button and plug it in"
        case .choose: "Choose the drive RPI-RP2"
        case .waiting: "Waiting for the board"
        case .installed: "Installed"
        case .didNotStart: "It did not start"
        }
    }

    var words: [String] {
        switch self {
        case .notInBuild: ["This copy of Rev0 came without the file for a board, so it cannot put one on yet. Everything else about the circuit works."]
        case .supplyOut: ["It is the red wire. Without it nothing can move while the board gets its file."]
        case .holdAndPlug: ["Hold the white button on the Pico W, plug its USB cable into this \(ThisDevice.name), and then let go. The board shows itself as a drive."]
        case .choose: ["Rev0 makes a file, and you save it on that drive. The drive goes away by itself, which is as it should be.", "This file is for this board only."]
        case .waiting: ["It speaks as soon as it has started."]
        case .installed: ["Your board and this \(ThisDevice.name) know each other now.", "Put the red wire back."]
        case .didNotStart: ["Rev0 heard nothing for half a minute. Take the cable out and begin with the first step again. A board that speaks later is still taken."]
        }
    }
}
