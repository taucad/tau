import RevZeroCore
import SwiftUI

/// One model, full screen, with everything else a tap away.
struct ProjectScreen: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @State private var isRenaming = false
    @State private var name = ""
    @State private var exported: ExportedFile?
    @State private var isExporting = false
    @State private var height: CGFloat = 0
    @Environment(\.horizontalSizeClass) private var width

    var body: some View {
        @Bindable var app = app
        HStack(spacing: 0) {
            model
            // CUSTOM: the system's inspector dims the model and lies over it when an iPad is upright.
            if isWide, let panel = app.panel {
                Divider()
                VStack(spacing: 0) {
                    HStack {
                        Text(panel.title).font(.headline).accessibilityAddTraits(.isHeader)
                        Spacer()
                        RoundButton("Done", symbol: "xmark") { app.panel = nil }
                    }
                    .padding(Theme.pad)
                    PanelContent(panel: panel, document: document)
                }
                .frame(width: 360)
                .transition(.move(edge: .trailing))
            }
        }
        .background(Theme.canvas)
        .animation(Theme.quick, value: app.panel)
        .navigationTitle(document.project.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        .toolbarTitleMenu {
            Button("Rename", systemImage: "pencil") {
                name = document.project.name
                isRenaming = true
            }
            Menu("Share", systemImage: "square.and.arrow.up") {
                Button("For 3D printing (3MF)") { export(.threeMf) }
                Button("For most other apps (STL)") { export(.stl) }
                if document.project.isExact { Button("For other CAD programs (STEP)") { export(.step) } }
                Button("For Apple’s viewers and AR (USDZ)") { export(.usdz) }
                Button("For drawing and animation (OBJ)") { export(.obj) }
            }
            .disabled(document.scene == nil || isExporting)
        }
        .alert("Rename project", isPresented: $isRenaming) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { document.rename(name) }
        }
        .sheet(item: isWide ? .constant(nil) : $app.panel) { PanelSheet(panel: $0, document: document) }
        .sheet(item: $exported) { ShareSheet(file: $0.url) }
        .fullScreenCover(isPresented: $app.isInRoom) { RoomScreen(document: document) }
    }

    private var model: some View {
        ZStack {
            Theme.canvas.ignoresSafeArea()
            if let renderer = app.renderer {
                ModelView(document: document, renderer: renderer, bottomInset: isCovered ? height * 0.45 : 60)
                    .ignoresSafeArea()
            }
            if document.isEmpty, !app.agent.isWorking {
                ContentUnavailableView("Nothing here yet", systemImage: "cube", description: Text("Say what you want to make."))
                    .allowsHitTesting(false)
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .overlay(alignment: .topTrailing) {
            if document.isBuilding || isExporting {
                ProgressView().padding(Theme.pad).transition(.opacity).accessibilityLabel("Building")
            }
        }
        // A sheet brings its own bar; a second one would only show through it.
        .safeAreaInset(edge: .bottom) { if !isCovered { dock } }
    }

    /// Room for a panel beside the model, as on an iPad. Elsewhere it is a sheet over the lower half.
    private var isWide: Bool { width == .regular }
    private var isCovered: Bool { app.panel != nil && !isWide }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button("Undo", systemImage: "arrow.uturn.backward") { document.undo() }.disabled(!document.canUndo)
            Button("Redo", systemImage: "arrow.uturn.forward") { document.redo() }.disabled(!document.canRedo)
        }
        ToolbarSpacer(.fixed, placement: .topBarTrailing)
        ToolbarItem(placement: .topBarTrailing) {
            Button("See it in the room", systemImage: "arkit") { app.isInRoom = true }.disabled(document.scene == nil)
        }
    }

    private var dock: some View {
        VStack(spacing: Theme.gap) {
            if let failure = document.failure, !app.agent.isWorking {
                Label(failure, systemImage: "exclamationmark.triangle")
                    .font(.footnote).foregroundStyle(Theme.warning).lineLimit(3)
                    .padding(.horizontal, Theme.pad).padding(.vertical, 10)
                    .background(Theme.card, in: .capsule)
                    .padding(.horizontal, Theme.pad)
            }
            // One row while the bar is at rest.
            AgentBar(actions: [
                .init(title: "Parameters", symbol: "slider.horizontal.3") { app.panel = .parameters },
                .init(title: "Parts", symbol: "square.stack.3d.up") { app.panel = .parts },
                .init(title: "Conversation", symbol: "text.bubble") { app.panel = .conversation },
            ])
        }
        .frame(maxWidth: Theme.barWidth)
    }

    private func export(_ format: ExportFormat) {
        isExporting = true
        Task {
            defer { isExporting = false }
            do {
                let data = try await document.engine.export(source: document.source, overrides: document.overrideList, format: format)
                exported = try ExportedFile(data: data, name: document.project.name, format: format)
            } catch {
                app.problem = message(for: error)
            }
        }
    }
}

struct ExportedFile: Identifiable {
    let url: URL
    var id: URL { url }

    init(data: Data, name: String, format: ExportFormat) throws {
        let kind = switch format {
        case .stl: "stl"
        case .threeMf: "3mf"
        case .obj: "obj"
        case .step: "step"
        case .usdz: "usdz"
        }
        let safe = name.replacing(/[^\p{L}\p{N} _-]/, with: "").trimmingCharacters(in: .whitespaces)
        url = .temporaryDirectory.appending(path: "\(safe.isEmpty ? "Model" : safe).\(kind)")
        try data.write(to: url, options: .atomic)
    }
}

// NATIVE: UIActivityViewController. ShareLink wants the file before the person picks a format.
private struct ShareSheet: UIViewControllerRepresentable {
    let file: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [file], applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// A panel over the lower half, while the model stays in reach above.
private struct PanelSheet: View {
    let panel: Panel
    let document: ModelDocument
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            PanelContent(panel: panel, document: document)
                .navigationTitle(panel.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() } } }
                .safeAreaBar(edge: .bottom) { AgentBar() } // NATIVE: blurs what scrolls beneath
        }
        .presentationDetents([.medium, .large])
        .presentationBackgroundInteraction(.enabled(upThrough: .medium))
        .presentationContentInteraction(.scrolls)
    }
}

/// Parameters, parts or the conversation.
private struct PanelContent: View {
    let panel: Panel
    let document: ModelDocument

    var body: some View {
        switch panel {
        case .parameters: ParametersPanel(document: document)
        case .parts where document.project.isAssembly: AssemblyPanel(document: document)
        case .parts: PartsPanel(document: document)
        case .conversation: ConversationPanel(document: document)
        }
    }
}
