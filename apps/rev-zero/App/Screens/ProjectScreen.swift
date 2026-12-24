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

    var body: some View {
        @Bindable var app = app
        ZStack {
            Theme.canvas.ignoresSafeArea()
            if let renderer = app.renderer {
                ModelView(document: document, renderer: renderer, bottomInset: app.panel == nil ? 60 : height * 0.45)
                    .ignoresSafeArea()
            }
            if document.isEmpty, !app.agent.isWorking {
                ContentUnavailableView("Nothing here yet", systemImage: "cube", description: Text("Say what you want to make."))
                    .allowsHitTesting(false)
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        // A panel brings its own bar; a second one would only show through it.
        .safeAreaInset(edge: .bottom) { if app.panel == nil { dock } }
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
        .sheet(item: $app.panel) { PanelSheet(panel: $0, document: document) }
        .sheet(item: $exported) { ShareSheet(file: $0.url) }
        .fullScreenCover(isPresented: $app.isInRoom) { RoomScreen(document: document) }
    }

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
            HStack(spacing: Theme.gap) {
                RoundButton("Sliders", symbol: "slider.horizontal.3") { app.panel = .sliders }
                RoundButton("Parts", symbol: "square.stack.3d.up") { app.panel = .parts }
                RoundButton("Conversation", symbol: "text.bubble") { app.panel = .conversation }
                Spacer()
                if document.isBuilding || isExporting { ProgressView().transition(.opacity).accessibilityLabel("Building") }
            }
            .padding(.horizontal, Theme.pad)
            AgentBar()
        }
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

/// Sliders, parts or the conversation, over the lower half while the model stays in reach above.
private struct PanelSheet: View {
    let panel: Panel
    let document: ModelDocument
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                switch panel {
                case .sliders: SlidersPanel(document: document)
                case .parts where document.project.isAssembly: AssemblyPanel(document: document)
                case .parts: PartsPanel(document: document)
                case .conversation: ConversationPanel(document: document)
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() } } }
            .safeAreaBar(edge: .bottom) { AgentBar() } // NATIVE: blurs what scrolls beneath
        }
        .presentationDetents([.medium, .large])
        .presentationBackgroundInteraction(.enabled(upThrough: .medium))
        .presentationContentInteraction(.scrolls)
    }
}
