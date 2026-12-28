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
    /// Nothing can be shared while a build or an export runs.
    var isBusy = false
    /// Room between the buttons on both sides. A longer name ends in dots, before the system puts buttons away for it.
    let width: CGFloat
    let rename: () -> Void
    let showSettings: () -> Void
    let export: (ExportFormat) -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        // CUSTOM: the system's own title menu can show neither the size nor that a build failed.
        Menu {
            if let failure = document.failure { Section("Not built") { Text(failure) } }
            if let visit { roomItems(visit.room) } else { viewerItems }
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
                    .styled(.title)
                    .lineLimit(1)
                    .contentTransition(.numericText())
                Image(systemName: "chevron.down").mark(beside: .detail).accessibilityHidden(true)
            }
            .surface(.bar)
            .frame(minHeight: visit == nil ? Theme.target : nil)
            .frame(maxWidth: visit == nil ? width : nil)
            .contentShape(.rect)
        }
        .modifier(Backing(isInRoom: visit != nil, width: width))
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .animation(Theme.quick, value: title)
        .accessibilityHint(visit == nil ? "Project and viewer settings" : "Size and project settings")
        .accessibilityShowsLargeContentViewer { Text(title) }
    }

    private var title: String {
        guard let visit else { return document.project.name }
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
        Section {
            Button("Undo", systemImage: "arrow.uturn.backward") { document.undo() }.disabled(!document.canUndo)
            Button("Redo", systemImage: "arrow.uturn.forward") { document.redo() }.disabled(!document.canRedo)
        }
    }

    @ViewBuilder private var viewerItems: some View {
        @Bindable var app = app
        Section {
            Toggle("Lines on edges", systemImage: "cube", isOn: $app.showsLines)
            Toggle("Grid", systemImage: "grid", isOn: $app.showsGrid)
        }
        .menuActionDismissBehavior(.disabled)
    }

    private var projectItems: some View {
        Section(document.project.name) {
            Button("Rename", systemImage: "pencil", action: rename)
            Button("Project settings", systemImage: "gearshape", action: showSettings)
            Menu("Share", systemImage: "square.and.arrow.up") {
                Button("For 3D printing (3MF)") { export(.threeMf) }
                Button("For most other apps (STL)") { export(.stl) }
                if document.project.isExact { Button("For other CAD programs (STEP)") { export(.step) } }
                Button("For Apple’s viewers and AR (USDZ)") { export(.usdz) }
                Button("For drawing and animation (OBJ)") { export(.obj) }
            }
            .disabled(document.scene == nil || isBusy)
        }
    }
}

/// Over the camera's picture the words need something behind them, like the buttons. It is the system's own glass button,
/// which turns into its menu by itself. Glass of ours under the words was a second layer to work out while a menu opened,
/// over a picture that never rests.
private struct Backing: ViewModifier {
    let isInRoom: Bool
    let width: CGFloat

    func body(content: Content) -> some View {
        if isInRoom {
            content.buttonStyle(.glass).buttonBorderShape(.capsule).controlSize(.large).frame(maxWidth: width) // NATIVE: Liquid Glass
        } else {
            content.buttonStyle(.plain)
        }
    }
}
