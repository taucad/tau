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
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var isStill
    @Environment(\.openURL) private var openURL
    /// The room behind the viewer, from when it is asked for until the viewer has the model back.
    @State private var visit: RoomVisit?
    @State private var viewpoint = Viewpoint()
    @State private var isRefused = false

    var body: some View {
        @Bindable var app = app
        HStack(spacing: 0) {
            model
            // CUSTOM: the system's inspector dims the model and lies over it when an iPad is upright.
            if isWide, !isTalking, let panel = app.panel {
                Divider().ignoresSafeArea()
                VStack(spacing: 0) {
                    HStack {
                        Text(panel.title).font(.headline).accessibilityAddTraits(.isHeader)
                        Spacer()
                        RoundButton("Done", symbol: "xmark") { app.panel = nil }
                    }
                    // Level with the button over the model beside it.
                    .padding(.horizontal, Theme.pad).padding(.top, 8).padding(.bottom, Theme.gap)
                    PanelContent(panel: panel, document: document)
                }
                .frame(width: 360)
                .background(Theme.canvas)
                .environment(\.colorScheme, scheme)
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
        .sheet(isPresented: Binding(get: { isCovered }, set: { if !$0, isCovered { app.panel = nil } })) { PanelSheet(document: document).preferredColorScheme(isRoomOpen ? .dark : app.appearance.scheme) }
        .sheet(item: $exported) { ShareSheet(file: $0.url) }
        .toolbarColorScheme(scheme, for: .navigationBar)
        .onChange(of: app.isInRoom, initial: true) { if app.isInRoom { enterRoom() } else { leaveRoom() } }
        .onChange(of: isRoomOpen && app.isInRoom) { _, isThere in
            app.roomPicture = isThere ? { [weak visit = self.visit] in await visit?.camera?.picture() } : nil
        }
        .onChange(of: isRoomBlind) {
            guard isRoomBlind else { return }
            app.isInRoom = false
            app.problem = "The camera is not giving a picture. Close other apps that use it and try again."
        }
        .onDisappear { app.roomPicture = nil }
        .alert("The camera is off", isPresented: $isRefused) {
            Button("Not now", role: .cancel) {}
            Button("Open Settings") { if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) } }
        } message: {
            Text("Allow the camera in Settings to see your model in the room.")
        }
    }

    // MARK: - The room

    private var isRoomOpen: Bool { visit?.isOpen == true }
    /// The camera never gave a picture, so the room never opened.
    private var isRoomBlind: Bool { visit.map { !$0.isOpen && $0.camera?.isBlind == true } ?? false }

    private func enterRoom() {
        if let visit { return visit.comeBack() }
        let visit = RoomVisit(viewpoint: viewpoint, isStill: isStill, measurements: document.measurements)
        self.visit = visit
        Task {
            let isAllowed = await RoomCamera.isAllowed()
            // It may have been left again while the system asked.
            guard self.visit === visit, app.isInRoom else { return }
            guard isAllowed else {
                isRefused = true
                app.isInRoom = false
                return
            }
            visit.start()
        }
    }

    private func leaveRoom() {
        visit?.leave { visit = nil }
    }

    private var model: some View {
        ZStack {
            Theme.canvas.ignoresSafeArea()
            if let visit { RoomLayer(visit: visit, document: document, bottomInset: covered).allowsHitTesting(isRoomOpen) }
            if let renderer = app.renderer {
                ModelView(
                    document: document, renderer: renderer, lines: app.showsLines, grid: app.showsGrid,
                    isAway: visit?.needsViewer == false, viewpoint: viewpoint, bottomInset: covered
                )
                .ignoresSafeArea()
                .opacity(viewerOpacity)
                .allowsHitTesting(!isRoomOpen)
                .accessibilityHidden(isTalking || isRoomOpen)
            }
            if document.isEmpty, !app.agent.isWorking, !isTalking {
                ContentUnavailableView("Nothing here yet", systemImage: "cube", description: Text("Say what you want to make."))
                    .allowsHitTesting(false)
            }
            if isTalking {
                ConversationPanel(document: document)
                    .environment(\.colorScheme, scheme)
                    .transition(.opacity)
                    .accessibilityAction(.escape) { app.panel = nil }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .overlay(alignment: .top) {
            if let visit, visit.isOpen, !isTalking {
                RoomControls(visit: visit, document: document)
                    // Between the buttons on both sides.
                    .padding(.horizontal, Theme.pad).padding(.top, 8)
                    .environment(\.colorScheme, scheme)
                    .transition(.opacity)
            }
        }
        .overlay(alignment: .topTrailing) {
            HStack(spacing: Theme.gap) {
                if document.isBuilding || isExporting { ProgressView().transition(.opacity).accessibilityLabel("Building") }
                if !isTalking {
                    if let visit, visit.isOpen {
                        RoundButton("Place again", symbol: "viewfinder") { if let camera = visit.camera { visit.room.placeAgain(with: camera) } }
                    } else {
                        viewerSettings
                    }
                }
            }
            .padding(.horizontal, Theme.pad).padding(.top, 8)
            .environment(\.colorScheme, scheme)
        }
        // A sheet brings its own bar; a second one would only show through it.
        .safeAreaBar(edge: .bottom) { if !isCovered { dock.environment(\.colorScheme, scheme) } } // NATIVE: blurs the messages that scroll beneath
    }

    /// Controls float over a camera picture in the room, whatever the phone's own appearance.
    private var scheme: ColorScheme { isRoomOpen ? .dark : colorScheme }
    private var covered: CGFloat { isCovered ? height * 0.45 : 60 }
    private var viewerOpacity: Double {
        #if DEBUG
        if isRoomOpen, Demo.view == "room-entering" { return 0.5 }
        #endif
        return isRoomOpen ? 0 : 1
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
    private var isCovered: Bool { app.panel != nil && !isTalking && !isWide }
    /// The conversation lies over the model on every screen.
    private var isTalking: Bool { app.panel == .conversation }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            Button("Undo", systemImage: "arrow.uturn.backward") { document.undo() }.disabled(!document.canUndo)
            Button("Redo", systemImage: "arrow.uturn.forward") { document.redo() }.disabled(!document.canRedo)
        }
        ToolbarSpacer(.fixed, placement: .topBarTrailing)
        ToolbarItem(placement: .topBarTrailing) {
            Toggle(isOn: Binding(get: { app.isInRoom }, set: { app.isInRoom = $0 })) { // NATIVE: filled while it is on
                if app.isInRoom, !isRoomOpen { ProgressView() } else { Label("See it in the room", systemImage: "arkit") }
            }
            .accessibilityLabel("See it in the room")
            .disabled(document.scene == nil && !app.isInRoom)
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
        .presentationDetents([.medium, .large])
        .presentationBackgroundInteraction(.enabled(upThrough: .medium))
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
