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
            if isWide, !isTalking, !app.isInRoom, let panel = app.panel {
                Divider().ignoresSafeArea()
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
            Button("Project settings", systemImage: "gearshape") {
                // On a phone the panel is a sheet too, and there is room for one.
                if isCovered { app.panel = nil }
                app.projectInSettings = document.project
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
            Button("Rename") { app.rename(document, to: name) }
        }
        // One sheet for every panel, so its buttons change what is in it and it stays up.
        .sheet(isPresented: Binding(get: { isCovered }, set: { if !$0, isCovered { app.panel = nil } })) { PanelSheet(document: document) }
        .sheet(item: $exported) { ShareSheet(file: $0.url) }
        .fullScreenCover(isPresented: $app.isInRoom) { RoomScreen(document: document) }
    }

    private var model: some View {
        ZStack {
            Theme.canvas.ignoresSafeArea()
            if let renderer = app.renderer {
                ModelView(
                    document: document, renderer: renderer, lines: app.showsLines, grid: app.showsGrid,
                    bottomInset: isCovered ? height * 0.45 : 60
                )
                .ignoresSafeArea()
                .accessibilityHidden(isTalking)
            }
            if document.isEmpty, !app.agent.isWorking, !isTalking {
                ContentUnavailableView("Nothing here yet", systemImage: "cube", description: Text("Say what you want to make."))
                    .allowsHitTesting(false)
            }
            if isTalking {
                ConversationPanel(document: document)
                    .transition(.opacity)
                    .accessibilityAction(.escape) { app.panel = nil }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .overlay(alignment: .topTrailing) {
            HStack(spacing: Theme.gap) {
                if document.isBuilding || isExporting { ProgressView().transition(.opacity).accessibilityLabel("Building") }
                if !isTalking { viewerSettings }
            }
            .padding(.horizontal, Theme.pad).padding(.top, 8)
        }
        // A sheet brings its own bar; a second one would only show through it.
        .safeAreaBar(edge: .bottom) { if !isCovered { dock } } // NATIVE: blurs the messages that scroll beneath
    }

    /// How the model is drawn.
    private var viewerSettings: some View {
        @Bindable var app = app
        return Menu { // NATIVE
            Toggle("Lines on edges", systemImage: "cube", isOn: $app.showsLines)
            Toggle("Grid", systemImage: "grid", isOn: $app.showsGrid)
        } label: {
            Image(systemName: "eye")
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(.primary)
                .frame(width: Theme.target, height: Theme.target)
                .contentShape(.circle)
        }
        .menuActionDismissBehavior(.disabled)
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .circle) // NATIVE: Liquid Glass
        .accessibilityLabel("Viewer settings")
        .accessibilityShowsLargeContentViewer { Label("Viewer settings", systemImage: "eye") }
    }

    /// Room for a panel beside the model, as on an iPad. Elsewhere it is a sheet over the lower half.
    private var isWide: Bool { width == .regular }
    private var isCovered: Bool { app.panel != nil && !isTalking && !isWide && !app.isInRoom }
    /// The conversation lies over the model on every screen.
    private var isTalking: Bool { app.panel == .conversation }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button("Undo", systemImage: "arrow.uturn.backward") { document.undo() }.disabled(!document.canUndo)
            Button("Redo", systemImage: "arrow.uturn.forward") { document.redo() }.disabled(!document.canRedo)
        }
        ToolbarSpacer(.fixed, placement: .topBarTrailing)
        ToolbarItem(placement: .topBarTrailing) {
            Button("See it in the room", systemImage: "arkit") {
                app.panel = nil
                app.isInRoom = true
            }
            .disabled(document.scene == nil)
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
            AgentBar(actions: AgentBar.panels(of: app))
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
struct PanelSheet: View {
    let document: ModelDocument
    /// How high it opens. It can always be pulled up to the whole screen.
    var height = PresentationDetent.medium
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    /// What stays in the sheet while it slides away.
    @State private var last = Panel.parameters
    private var panel: Panel { app.panel.flatMap { $0 == .conversation ? nil : $0 } ?? last }

    var body: some View {
        NavigationStack {
            PanelContent(panel: panel, document: document)
                .navigationTitle(panel.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Done", systemImage: "xmark") { dismiss() } } }
                .safeAreaBar(edge: .bottom) { AgentBar(actions: AgentBar.panels(of: app)) } // NATIVE: blurs what scrolls beneath
        }
        .onChange(of: app.panel, initial: true) { last = panel }
        .presentationDetents([height, .large])
        .presentationBackgroundInteraction(.enabled(upThrough: height))
        .presentationContentInteraction(.scrolls)
    }
}

/// Parameters, parts or the conversation.
struct PanelContent: View {
    let panel: Panel
    let document: ModelDocument

    var body: some View {
        Group {
            switch panel {
            case .parameters: ParametersPanel(document: document)
            case .parts where document.project.isAssembly: AssemblyPanel(document: document)
            case .parts: PartsPanel(document: document)
            case .conversation: ConversationPanel(document: document)
            }
        }
        .scrollDismissesKeyboard(.interactively)
    }
}
