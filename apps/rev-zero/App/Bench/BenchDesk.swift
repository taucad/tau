import CryptoKit
import RevZeroCore
import SwiftUI

/// The circuit of one project beside a board on the person's desk.
///
/// When the board may move, what is shown and every byte that goes to it are the core's (`electronics/bench.rs`). This carries
/// the bytes, reads the circuit after an edit, and keeps the keys.
@Observable
final class BenchDesk {
    /// The project has a circuit in it.
    private(set) var isCircuit = false
    /// What was read of it last. It stays in sight while an edit is read.
    private(set) var page: BenchPage?
    /// Why there is none.
    private(set) var problem: String?
    private(set) var isReading = false
    private(set) var shown: BenchShown
    /// What the panel cannot say, such as a Keychain that does not open.
    var fault: String?
    var isInstalling = false
    /// The file for one board, while the system asks where it goes.
    private(set) var handedOver: URL?

    @ObservationIgnored weak var document: ModelDocument?
    @ObservationIgnored private var link: BenchLink
    @ObservationIgnored private var reading: BenchReading?
    @ObservationIgnored private var reads: Task<Void, Never>?
    @ObservationIgnored private var waits: Task<Void, Never>?
    @ObservationIgnored private var bluetooth: BenchBluetooth?
    /// The same file, until the sheet closes: nobody says when the system has read all of it.
    @ObservationIgnored private var made: URL?
    @ObservationIgnored private var hasKeys = false
    @ObservationIgnored private var isPanelOpen = false

    private static let keys = "bench-keys"

    init() {
        let link = BenchLink(keys: Data())
        self.link = link
        shown = link.shown()
    }

    // MARK: - The open circuit

    /// The project is another one, however little was changed. It ends the person's word at once, and the circuit is read
    /// when no more changes come.
    func edited() {
        guard document != nil else { return }
        #if DEBUG
        if isMadeUp { return }
        #endif
        if reading != nil { take(link.edited(reading: nil)) }
        reads?.cancel()
        reads = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled, let self, let document else { return }
            isReading = isCircuit
            let found = await Self.read(document.files, source: document.source, overrides: document.project.overrideList, with: document.engine)
            guard !Task.isCancelled else { return }
            took(found)
        }
    }

    private nonisolated enum Found: Sendable {
        case none
        case circuit(BenchReading, BenchPage)
        case unreadable(String)
    }

    private nonisolated static func read(
        _ files: [String: String], source: String, overrides: [ParameterOverride], with engine: EngineHost
    ) async -> Found {
        guard files.values.contains(where: { benchIsIn(text: $0) }) else { return .none }
        do {
            guard let reading = try await engine.bench(source: source, overrides: overrides) else { return .none }
            return .circuit(reading, reading.page())
        } catch BenchProblem.Reading(let reason) {
            return .unreadable(reason)
        } catch {
            return .unreadable(error.localizedDescription)
        }
    }

    private func took(_ found: Found) {
        isReading = false
        switch found {
        case .none: (isCircuit, page, problem, reading) = (false, nil, nil, nil)
        case .unreadable(let reason): (isCircuit, page, problem, reading) = (true, nil, reason, nil)
        case .circuit(let reading, let page):
            (isCircuit, self.page, problem, self.reading) = (true, page, nil, reading)
            take(link.edited(reading: reading))
        }
    }

    // MARK: - What the person does

    func confirm() { if let reading { take(link.confirm(reading: reading)) } }
    func letItMove() { take(link.tap()) }
    func stop() { take(link.stop()) }
    func slide(_ slider: BenchSlider, to value: Double) {
        take(link.slide(value: slider.value, to: value))
        document?.trial.slide(slider.name, to: value)
    }

    // MARK: - What the assistant does

    /// As `slide`, but only while the person lets the board move. False: nothing was changed.
    func setForAssistant(_ slider: BenchSlider, to value: Double) -> Bool {
        guard let answer = link.assistantSets(value: slider.value, to: value) else { return false }
        take(answer)
        document?.trial.slide(slider.name, to: value)
        return true
    }
    func stopForAssistant() { take(link.assistantStops()) }
    /// What was edited last is read.
    func settled() async {
        while let last = reads {
            await last.value
            if last == reads { return }
        }
    }

    /// A trial has begun: its programs go to where the sliders are.
    func tellTrial() { page?.sliders.forEach { document?.trial.slide($0.name, to: place(of: $0)) } }
    func place(of slider: BenchSlider) -> Double { shown.at.indices.contains(Int(slider.value)) ? shown.at[Int(slider.value)] : slider.scale.least }

    // MARK: - The board

    /// The panel is on the screen, so boards are looked for. The system asks the person once whether Rev0 may use Bluetooth.
    func opens() {
        isPanelOpen = true
        look()
    }

    /// A board that is linked stays so: the person may look at the parts while it moves.
    func closes() {
        isPanelOpen = false
        rest()
    }

    private func look() {
        #if DEBUG
        if isMadeUp { return }
        #endif
        guard readKeys() else { return }
        settle(link.looksAgain())
        if bluetooth == nil { bluetooth = BenchBluetooth(desk: self) }
        bluetooth?.look()
    }

    private func rest() { if !isPanelOpen, !isInstalling { bluetooth?.rest() } }

    /// The app is about to leave the screen, or something covers it. The board stops, and the link stays for the way back.
    func left() { if bluetooth != nil { take(link.left()) } }

    /// The app left the screen. Without a link the board stops by itself, also when the word to stop never arrived.
    func away() {
        guard let bluetooth else { return }
        left()
        bluetooth.close()
    }

    func returned() { if bluetooth != nil, isPanelOpen || isInstalling { look() } }

    /// The project leaves the screen.
    func close() {
        away()
        reads?.cancel()
        waits?.cancel()
        putAwayFile()
        (bluetooth, isInstalling, isPanelOpen) = (nil, false, false)
    }

    // MARK: - What the board says

    func heard(_ radio: BenchRadio) { take(link.radio(radio: radio)) }
    func connected(carries bytes: Int) { take(link.connected(carries: UInt32(clamping: bytes))) }
    func heard(_ bytes: Data) { take(link.hear(bytes: bytes, own: Self.random(.bits128))) }
    func gone() { take(link.gone()) }

    private func take(_ answer: BenchAnswer) {
        // First, so that "stop" waits for nothing.
        bluetooth?.send(answer.packets)
        if answer.leaves { bluetooth?.leave() }
        settle(answer.shown)
    }

    /// The board says something ten times a second, and most of the time nothing is new.
    private func settle(_ now: BenchShown) {
        guard now != shown else { return }
        let before = shown
        shown = now
        if now.install == .installed, before.install != .installed { waits?.cancel() }
    }

    // MARK: - Putting Rev0 on a board

    func beginInstall() {
        guard readKeys() else { return }
        // The sheet covers "Stop".
        left()
        settle(link.installBegins(hasFirmware: Self.firmware != nil))
        isInstalling = true
        look()
    }

    func endInstall() {
        isInstalling = false
        waits?.cancel()
        putAwayFile()
        rest()
    }

    func nextStep() { settle(link.installNext()) }
    func stepBack() { settle(link.installBack()) }

    /// Makes the file for one board. Its key is in the Keychain before the file is anywhere.
    func chooseDrive() {
        guard handedOver == nil, let image = Self.firmware, let key = link.installKey(new: Self.random(.bits256)),
              let bytes = benchFile(image: image, key: key.key) else { return }
        do {
            try Keychain.keep(key.keeps, as: Self.keys)
            let place = URL.temporaryDirectory.appending(path: "Rev0 for your board.uf2")
            try bytes.write(to: place, options: .atomic)
            settle(link.installHandsOver(key: key))
            (made, handedOver) = (place, place)
        } catch {
            fault = "The file could not be made: \(error.localizedDescription)"
        }
    }

    /// The system is done with the file. When nothing was copied as far as it knows, the sheet stays where it is, and a board
    /// that speaks all the same is believed.
    func handed(isCopied: Bool) {
        handedOver = nil
        guard isCopied else { return }
        settle(link.installCopied())
        look()
        waits?.cancel()
        waits = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, let self, shown.install == .waiting else { return }
                settle(link.installWaited())
            }
        }
    }

    /// It has the key of a board in it.
    private func putAwayFile() {
        if let made { try? FileManager.default.removeItem(at: made) }
        (made, handedOver) = (nil, nil)
    }

    static var hasFirmware: Bool { firmware != nil }
    /// The image for a board, when this build has it and it is the one that belongs to this app.
    private static let firmware: Data? = {
        guard let place = Bundle.main.url(forResource: "rev0-pico-w", withExtension: "bin", subdirectory: "firmware"),
              let image = try? Data(contentsOf: place), benchIsFirmware(image: image) else { return nil }
        return image
    }()

    // MARK: - Keys

    /// Bytes of the system's generator.
    private static func random(_ size: SymmetricKeySize) -> Data { SymmetricKey(size: size).withUnsafeBytes { Data($0) } }

    /// Read when a board is first asked for. False when the Keychain does not open, which is not the same as having no keys.
    private func readKeys() -> Bool {
        if hasKeys { return true }
        do {
            link = BenchLink(keys: try Keychain.kept(Self.keys) ?? Data())
            hasKeys = true
            settle(link.shown())
            if let reading { take(link.edited(reading: reading)) }
            return true
        } catch {
            fault = "The keys of your boards could not be read. Unlock this \(ThisDevice.name) and try again."
            return false
        }
    }

    #if DEBUG
    /// Nothing is looked for: `--demo bench…` says what is shown.
    @ObservationIgnored private var isMadeUp = false

    /// The circuit is the open one, as the core reads it. False when it has none.
    func show(_ shown: BenchShown) async -> Bool {
        await reads?.value
        guard page != nil else { return false }
        (isMadeUp, self.shown) = (true, shown)
        return true
    }
    #endif
}

extension View {
    /// Keeps "Stop" in sight while a board may move: what covers the whole project stops it, and so does leaving it.
    func stopsBench(of document: ModelDocument) -> some View { modifier(BenchStopped(document: document)) }
}

private struct BenchStopped: ViewModifier {
    let document: ModelDocument
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content
            .onChange(of: app.isProjectCovered) { if $1 { document.bench.left() } }
            .onChange(of: document.bench.fault) {
                guard let fault = document.bench.fault else { return }
                app.problem = fault
                document.bench.fault = nil
            }
    }
}
