import RevZeroCore
import SwiftUI

/// The middle of the top row over a model, which says what matters now and holds what is needed less often.
///
/// It is the only place above the model with words in it. Over the drawn model it is the project's name, in the room it
/// is the size, and while the camera cannot see it says so. Nothing is ever laid out below it, so the model keeps the
/// height.
struct ProjectTitle: View {
    let document: ModelDocument
    /// The room, while it is what is seen.
    var visit: RoomVisit?
    /// Nothing can be shared while an export runs.
    var isBusy = false
    let showSettings: () -> Void
    let export: (ExportFormat) -> Void
    /// Shares the model together with how its checks stand.
    var exportChecked: () -> Void = {}
    /// Nothing while the model on the screen cannot be tried.
    var turnOnGravity: (() -> Void)?
    /// Works out how the model does: the study with this name, or the only one. None while there is nothing to check.
    var check: ((ProjectStudy.ID?) -> Void)?
    /// What the row has no room for stands in the menu (`top_rows` in the core).
    var goToRoom: (() -> Void)?
    var hasChanges = false
    @Environment(AppModel.self) private var app

    var body: some View {
        // CUSTOM: the system's own title menu can show neither the size nor that a build failed.
        MenuButton {
            if let failure = document.failure { Section("Not built") { Text(failure) } }
            if let visit { roomItems(visit.room) }
            if let goToRoom { Button("See it in the room", systemImage: "arkit", action: goToRoom).disabled(!document.hasModel) }
            if hasChanges { changes }
            Section {
                Button(Act.gravity.title, systemImage: "atom") { turnOnGravity?() }.disabled(turnOnGravity == nil)
                if visit == nil, document.checks.isOffered, document.hasModel {
                    ChecksButton(checks: document.checks)
                } else if let check {
                    if document.check.studies.count > 1 {
                        Menu(CheckRow.title(for: document.check), systemImage: CheckRow.symbol) { // NATIVE
                            ForEach(document.check.studies) { study in Button(study.name) { check(study.id) } }
                        }
                    } else {
                        Button(CheckRow.title(for: document.check), systemImage: CheckRow.symbol) { check(nil) }
                    }
                }
                if visit == nil { viewMenu }
            }
            projectItems
        } label: {
            HStack(spacing: 6) {
                if document.failure != nil {
                    Image(systemName: "exclamationmark.triangle.fill").warningSign(beside: .detail).accessibilityLabel("Not built")
                } else if visit?.room.holdsSize == true {
                    Image(systemName: "lock.fill").styled(.choice).accessibilityLabel("Size locked")
                }
                Text(title)
                    .monospacedDigit()
                    // With Button Shapes on, the system draws a line under the words of a menu. The pill is its shape.
                    .underline(false)
                    .styled(.title)
                    .lineLimit(1)
                    .contentTransition(.numericText())
                Image(systemName: "chevron.down").mark(beside: .detail).accessibilityHidden(true)
            }
            .titleRoom()
        }
        .buttonStyle(.plain)
        // The menu that comes out of it is the system's and moves by itself, so this does not answer to the finger as well.
        .titleGlass()
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .animation(Theme.quick, value: title)
        .accessibilityHint(visit == nil ? "Project and viewer settings" : "Size and project settings")
        .accessibilityShowsLargeContentViewer { Text(title) }
        #if DEBUG
        // It is empty for a moment while the system makes the bar.
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { if !$0.isEmpty { DemoHold.places["title"] = $0 } }
        #endif
    }

    private var title: String {
        guard let visit else { return document.idea.map { "\($0) · \(document.about.name)" } ?? document.about.name }
        if visit.isBlind { return "No picture" }
        switch visit.camera?.sense {
        case .lost: return "Lost its place"
        case .blank: return "Too dark to see"
        default: break
        }
        return visit.room.percent == 100 ? "Life size" : (Double(visit.room.percent) / 100).formatted(.percent.precision(.fractionLength(0)))
    }

    // MARK: - What it holds

    @ViewBuilder private func roomItems(_ room: Room) -> some View {
        Section {
            Button("Life size", systemImage: "ruler") { withAnimation(Theme.quick) { room.lifeSize() } }.disabled(room.percent == 100)
            Toggle("Lock size", systemImage: "lock", isOn: Binding(get: { room.holdsSize }, set: { room.holdsSize = $0 }))
        }
        if app.flags.contains(.debugging) {
            Toggle(
                "Adjust brightness", systemImage: "sun.max",
                isOn: Binding(get: { room.showsBrightness }, set: { isOn in withAnimation(Theme.quick) { room.showsBrightness = isOn } })
            )
        }
    }

    private var changes: some View {
        Section {
            Button("Undo", systemImage: "arrow.uturn.backward") { Task { await document.undo() } }.disabled(!document.canUndo)
            Button("Redo", systemImage: "arrow.uturn.forward") { Task { await document.redo() } }.disabled(!document.canRedo)
        }
    }

    /// How the model is drawn. It is set once and then left, so it stands a step away, under the name it has in a menu bar.
    private var viewMenu: some View {
        @Bindable var app = app
        return Menu("View", systemImage: "eye") { // NATIVE
            Group {
                Toggle("Lines on edges", systemImage: "cube", isOn: $app.showsLines)
                Toggle("Grid", systemImage: "grid", isOn: $app.showsGrid)
            }
            .menuActionDismissBehavior(.disabled)
        }
    }

    private var projectItems: some View {
        Section(document.about.name) {
            Button("History and ideas", systemImage: Panel.history.symbol) { app.panel = .history }
            if document.bench.isCircuit { Button(Act.bench.title, systemImage: Panel.bench.symbol) { app.panel = .bench } }
            Button("Project settings", systemImage: "gearshape", action: showSettings)
            Menu("Share", systemImage: "square.and.arrow.up") {
                Button("For 3D printing (3MF)") { export(.threeMf) }
                Button("For most other apps (STL)") { export(.stl) }
                if document.about.isExact { Button("For other CAD programs (STEP)") { export(.step) } }
                if document.hasFlatPattern { Button("For a sheet metal workshop (DXF)") { export(.dxf) } }
                Button("For Apple’s viewers and AR (USDZ)") { export(.usdz) }
                Button("For drawing and animation (OBJ)") { export(.obj) }
                ExportCheckedButton(checks: document.checks, export: exportChecked)
                Button("For robot simulators (MuJoCo)") { export(.mjcf) }
            }
            .disabled(!document.hasModel || document.isBuilding || isBusy)
        }
    }
}

// The list of checks changes with every step of a slider. So these two read it by themselves: the title or the screen would be
// laid out again each time.

/// The page of all checks, with how they stand under its name.
private struct ChecksButton: View {
    let checks: ChecksDesk

    var body: some View {
        Button { checks.open() } label: {
            Text("Checks")
            Text(checks.said.words)
            Image(systemName: CheckRow.symbol)
        }
    }
}

/// Nothing while the list is of another model or empty.
private struct ExportCheckedButton: View {
    let checks: ChecksDesk
    let export: () -> Void

    var body: some View {
        if checks.isCurrent, checks.answer?.list.parts.contains(where: { !$0.tests.isEmpty }) == true { Button("Model with its checks (USD)", action: export) }
    }
}
