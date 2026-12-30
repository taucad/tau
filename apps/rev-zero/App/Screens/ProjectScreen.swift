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
    @State private var size = CGSize.zero
    @Environment(\.isPanelBeside) private var isPanelBeside
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var isStill
    @Environment(\.openURL) private var openURL
    /// The room behind the viewer, from when it is asked for until the viewer has the model back.
    @State private var visit: RoomVisit?
    @State private var viewpoint = Viewpoint()
    @State private var isRefused = false

    var body: some View {
        #if DEBUG
        let _ = Stress.laysOut("project", Self._printChanges)
        #endif
        @Bindable var app = app
        HStack(spacing: 0) {
            model
            // CUSTOM: the system's inspector dims the model and lies over it when an iPad is upright.
            if isPanelBeside, app.isAtSessions, let team = app.agent.team {
                Divider().ignoresSafeArea()
                SessionsColumn(team: team).modifier(SideColumn(scheme: scheme, close: app.closeSessions))
            } else if isPanelBeside, !isTalking, let panel = app.panel {
                Divider().ignoresSafeArea()
                VStack(spacing: 0) {
                    PanelHeader(panel.title) { app.panel = nil } actions: {
                        if SmallWholeModel.isWanted(in: panel, of: document) {
                            RoundWholeModelButton(document: document)
                        }
                        if panel == .parameters, !document.parameters.isEmpty {
                            ResetAll(document: document) { ask in
                                RoundButton("Reset all", symbol: "arrow.counterclockwise", action: ask).opacity(document.hasChangedParameters ? 1 : 0.4)
                            }
                        }
                    }
                    .padding(.top, 8).padding(.bottom, Theme.gap)
                    PanelContent(panel: panel, document: document)
                }
                .modifier(SideColumn(scheme: scheme) { app.panel = nil })
            }
        }
        .background(Theme.canvas)
        .animation(Theme.quick, value: app.panel)
        .animation(Theme.quick, value: app.isAtSessions)
        .animation(Theme.quick, value: document.keeper.question)
        // Only the history shows how to come back from a look.
        .onChange(of: app.panel) { old, _ in if old == .history { Task { await document.look(at: nil) } } }
        .navigationTitle(document.about.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        .alert("Rename project", isPresented: $isRenaming) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { app.rename(document, to: name) }
        }
        // One sheet for every panel, so its buttons change what is in it and it stays up.
        .sheet(isPresented: Binding(get: { isCovered }, set: { if !$0, isCovered { app.panel = nil } })) { PanelSheet(document: document).environment(app).environment(\.isInPanelSheet, true).preferredColorScheme(isRoomOpen ? .dark : app.appearance.scheme) }
        .sheet(item: $exported) { ShareSheet(file: $0.url) }
        .toolbarColorScheme(scheme, for: .navigationBar)
        .onChange(of: wayBack) { old, new in
            guard let new else { return app.wayBack.land() }
            if old != nil, !isStill { app.wayBack.fly(to: new, scheme: scheme) }
        }
        .onChange(of: isCovered) { app.wayBack.isPanelLeaving = false }
        .onChange(of: app.isInRoom, initial: true) { if app.isInRoom { enterRoom() } else { leaveRoom() } }
        .onChange(of: isRoomOpen && app.isInRoom) { offerRoomPicture() }
        // A session on a phone covers this screen for a while.
        .onAppear(perform: offerRoomPicture)
        .onChange(of: isRoomBlind) {
            guard isRoomBlind else { return }
            app.isInRoom = false
            app.problem = "The camera is not giving a picture. Close other apps that use it and try again."
        }
        .onChange(of: document.trial.problem) {
            guard let problem = document.trial.problem else { return }
            app.problem = problem
            document.trial.problem = nil
        }
        .onChange(of: visit?.room.problem) { if let problem = visit?.room.problem { app.problem = problem } }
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
    private var isRoomBlind: Bool { visit.map { !$0.isOpen && $0.isBlind } ?? false }

    private func enterRoom() {
        document.trial.stop()
        document.check.close()
        document.measurements.began("going to the room")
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

    private func offerRoomPicture() {
        app.roomPicture = isRoomOpen && app.isInRoom ? { [weak visit = self.visit] in await visit?.camera?.picture() } : nil
    }

    private func leaveRoom() {
        document.trial.stop()
        document.measurements.began("coming back from the room")
        visit?.leave { visit = nil }
    }

    private var model: some View {
        ZStack {
            Theme.canvas.ignoresSafeArea()
            if let visit { RoomLayer(visit: visit, document: document, bottomInset: covered).allowsHitTesting(isRoomOpen) }
            if let renderer = app.renderer {
                ModelView(
                    document: document, renderer: renderer, lines: app.showsLines, grid: app.showsGrid,
                    isAway: visit?.needsViewer == false, isPictured: app.peek?.project == document.id,
                    viewpoint: viewpoint, onSight: { [document] in document.isInSight = true }, bottomInset: covered
                )
                .overlay { TrialForce(desk: document.trial).allowsHitTesting(false) }
                .overlay { CheckMark(desk: document.check).allowsHitTesting(false) }
                .ignoresSafeArea()
                .opacity(viewerOpacity)
                .animation(isLeaving ? Theme.quick : nil, value: isLeaving)
                .onDisappear { document.isInSight = false }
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
        .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
        // A sheet brings its own bar; a second one would only show through it.
        .safeAreaBar(edge: .bottom) { if !isCovered || app.wayBack.isPanelLeaving { bar.environment(\.colorScheme, scheme) } } // NATIVE: blurs the messages that scroll beneath
    }

    private var bar: some View {
        VStack(spacing: 0) {
            if let room = visit?.room, room.showsBrightness, isRoomOpen, !isTalking, app.flags.contains(.debugging) {
                RoomBrightness { withAnimation(Theme.quick) { room.showsBrightness = false } }
                    .transition(.scale(scale: 0.8).combined(with: .opacity))
            }
            // The conversation covers the model.
            if wayBack == .bar || document.isolated.isEmpty, !isTalking { WholeModelButton(document: document) }
            if !isTalking, !app.isInRoom, let question = document.keeper.question {
                OtherVersionCard(document: document, question: question).id(question.version)
            }
            if offersCheck { CheckRow(check: document.check, trial: canTry ? document.trial : nil) }
            if offersTrial { TrialBar(desk: document.trial) }
            AgentBar(placeholder: document.isEmpty ? "Describe it" : "Ask for a change", actions: AgentBar.panels(of: app))
        }
    }

    /// Over the bar there is one thing at a time, and the way back to the whole model and a question come first.
    private var offersTrial: Bool { canTry && !offersCheck }

    /// The same for what an analysis finds. With both there is one row for the two (`CheckRow`).
    private var offersCheck: Bool {
        CheckDesk.makeSource != nil && document.hasModel && document.keeper.question == nil && !isTalking && !app.isInRoom
            && (document.isolated.isEmpty || document.check.isShown)
    }

    private var canTry: Bool {
        document.hasModel && document.isolated.isEmpty && document.keeper.question == nil
            && !isTalking && (!app.isInRoom || isRoomReady) && (document.trial.isOn || !document.isFixed)
    }

    /// The model stands in the room, and the viewer has come to rest behind it: a trial goes by in one of the two.
    private var isRoomReady: Bool { visit.map { !$0.needsViewer && $0.room.isPlaced } ?? false }

    /// Controls float over a camera picture in the room, whatever the phone's own appearance.
    private var scheme: ColorScheme { isRoomOpen ? .dark : colorScheme }
    private var covered: CGFloat { isCovered ? size.height * 0.45 : ModelView.restInset + (document.check.isShown ? CheckRow.height : 0) }
    private var viewerOpacity: Double {
        #if DEBUG
        if isRoomOpen, Demo.view == "room-entering" { return 0.5 }
        #endif
        return isRoomOpen || isLeaving ? 0 : 1
    }
    /// Another project is on its way here and takes a while, and this one makes room for it.
    private var isLeaving: Bool { app.hidesLeft && app.goal != document.id }

    private var isCovered: Bool { app.panel != nil && !isTalking && !isPanelBeside }
    /// The conversation lies over the model on every screen.
    private var isTalking: Bool { app.panel == .conversation }

    /// Where the button stands that leads back from parts shown alone. The conversation covers the model, and with it the button.
    private var wayBack: WayBack.Place? {
        if document.isolated.isEmpty || isTalking { return nil }
        let isInPanel = isCovered ? !app.wayBack.isPanelLeaving : isPanelBeside && app.panel != nil && !app.isAtSessions
        return isInPanel ? .panel : .bar
    }

    /// What the buttons on both sides leave: one on the left, and on the right one over a conversation, or else two or three.
    private var titleWidth: CGFloat {
        // The bar goes on over a panel.
        let bar = size.width + (isPanelBeside && (app.isAtSessions || app.panel != nil && !isTalking) ? Theme.panelWidth : 0)
        return min(max(bar - (isTalking ? 150 : isRoomOpen ? 200 : 250), 90), 360)
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            ProjectTitle(
                document: document, visit: isRoomOpen && !isTalking ? visit : nil, isBusy: isExporting, width: titleWidth,
                rename: {
                    name = document.about.name
                    isRenaming = true
                },
                showSettings: {
                    // On a phone the panel is a sheet too, and there is room for one.
                    if isCovered { app.panel = nil }
                    app.projectInSettings = document.about
                },
                export: export
            )
            .environment(app)
            .environment(\.colorScheme, scheme)
            .opacity(isLeaving ? 0 : 1)
            .animation(Theme.quick, value: isLeaving)
        }
        if isTalking {
            // The conversation covers the model, so what acts on the model waits until it is in sight again.
            if let team, !team.sessions(of: 0).isEmpty {
                ToolbarItem(placement: .topBarTrailing) { SessionsButton(team: team) }
            }
        } else if let visit, isRoomOpen {
            // In the room its title holds undo and redo, so that the size and the way out never lose their place.
            ToolbarItem(placement: .topBarTrailing) {
                Button("Place again", systemImage: "viewfinder") { if let camera = visit.camera { visit.room.placeAgain(with: camera) } }
            }
        } else {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Undo", systemImage: "arrow.uturn.backward") { Task { await document.undo() } }.disabled(!document.canUndo)
                Button("Redo", systemImage: "arrow.uturn.forward") { Task { await document.redo() } }.disabled(!document.canRedo)
            }
        }
        if RoomCamera.isSupported, !isTalking {
            ToolbarSpacer(.fixed, placement: .topBarTrailing)
            ToolbarItem(placement: .topBarTrailing) {
                Toggle(isOn: Binding(get: { app.isInRoom }, set: { app.isInRoom = $0 })) { // NATIVE: filled while it is on
                    if app.isInRoom, !isRoomOpen { ProgressView() } else { Label("See it in the room", systemImage: "arkit") }
                }
                .accessibilityLabel("See it in the room")
                .disabled(!document.hasModel && !app.isInRoom)
            }
        }
    }

    private var team: Team? { app.agent.team.flatMap { $0.project == document.id && !document.about.chat.isEmpty ? $0 : nil } }

    private func export(_ format: ExportFormat) {
        isExporting = true
        Task {
            defer { isExporting = false }
            do {
                let data = try await document.export(format)
                exported = try await ExportedFile.write(data: data, name: document.about.name, format: format)
            } catch {
                app.problem = message(for: error)
            }
        }
    }
}

/// What stands at the right of the model.
private struct SideColumn: ViewModifier {
    let scheme: ColorScheme
    let close: () -> Void

    func body(content: Content) -> some View {
        content
            .frame(width: Theme.panelWidth)
            .background(Theme.canvas)
            .environment(\.colorScheme, scheme)
            .accessibilityElement(children: .contain)
            .accessibilityAction(.escape, close)
            .transition(.move(edge: .trailing))
    }
}

nonisolated struct ExportedFile: Identifiable, Sendable {
    let url: URL
    var id: URL { url }

    /// Some models are many megabytes, and the screen goes on meanwhile.
    @concurrent static func write(data: Data, name: String, format: ExportFormat) async throws -> ExportedFile {
        let kind = switch format {
        case .stl: "stl"
        case .threeMf: "3mf"
        case .obj: "obj"
        case .step: "step"
        case .dxf: "dxf"
        case .usdz: "usdz"
        }
        let url = URL.temporaryDirectory.appending(path: "\(safe(name)).\(kind)")
        try data.write(to: url, options: .atomic)
        return ExportedFile(url: url)
    }

    /// A project's name as that of a file.
    static func safe(_ name: String) -> String {
        let safe = name.replacing(/[^\p{L}\p{N} _-]/, with: "").trimmingCharacters(in: .whitespaces)
        return safe.isEmpty ? "Model" : safe
    }
}

// NATIVE: UIActivityViewController. ShareLink wants the file before the person picks a format.
struct ShareSheet: UIViewControllerRepresentable {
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
    @State private var height = PresentationDetent.medium
    private var panel: Panel { app.panel.flatMap { $0 == .conversation ? nil : $0 } ?? last }

    var body: some View {
        NavigationStack {
            PanelContent(panel: panel, document: document)
                .navigationTitle(panel.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if SmallWholeModel.isWanted(in: panel, of: document), !app.wayBack.isFlying {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button(WholeModelButton.title, systemImage: WholeModelButton.symbol, action: document.showWhole).disabled(document.isolated.isEmpty)
                        }
                        ToolbarSpacer(.fixed, placement: .topBarTrailing)
                    }
                    if panel == .parameters, !document.parameters.isEmpty {
                        ToolbarItem(placement: .topBarTrailing) {
                            ResetAll(document: document) { Button("Reset all", systemImage: "arrow.counterclockwise", action: $0) }
                        }
                    }
                }
                .closes { dismiss() }
                .safeAreaBar(edge: .bottom) { // NATIVE: blurs what scrolls beneath
                    AgentBar(placeholder: document.isEmpty ? "Describe it" : "Ask for a change", actions: AgentBar.panels(of: app))
                }
        }
        .background {
            Departure(
                spot: app.wayBack.panel, neighbours: panel == .parameters && !document.parameters.isEmpty ? 1 : 0,
                // Closed by a button the panel is gone already, and for the conversation there is no way back to show.
                leaves: { if let panel = app.panel, panel != .conversation { app.wayBack.isPanelLeaving = true } },
                stays: { if app.wayBack.isPanelLeaving { app.wayBack.isPanelLeaving = false } }
            )
        }
        .onChange(of: app.panel, initial: true) { last = panel }
        // Pulled up it hides the model, and with it the part that was tapped.
        .onChange(of: document.isolated) { if !document.isolated.isEmpty { height = .medium } }
        .presentationDetents([.medium, .large], selection: $height)
        .presentationBackgroundInteraction(.enabled(upThrough: .medium))
        .presentationContentInteraction(.scrolls)
    }
}

/// Puts every parameter back, once the person has said so. The button is the bar's own or a round one.
private struct ResetAll<Face: View>: View {
    let document: ModelDocument
    @ViewBuilder let face: (_ ask: @escaping () -> Void) -> Face
    @State private var isAsking = false

    var body: some View {
        face { isAsking = true }
            .disabled(!document.hasChangedParameters)
            .confirmationDialog("Reset all parameters?", isPresented: $isAsking, titleVisibility: .visible) { // NATIVE
                Button("Reset all", role: .destructive, action: document.resetParameters)
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Every value goes back to what the model was made with.")
            }
    }
}

/// Parameters, parts, the conversation or the history.
struct PanelContent: View {
    let panel: Panel
    let document: ModelDocument
    @Environment(AppModel.self) private var app

    var body: some View {
        Group {
            switch panel {
            case .parameters: ParametersPanel(document: document).disabled(document.isFixed)
            case .parts where document.about.isAssembly || !document.about.hasOutline && document.scene?.build.parts.isEmpty == false: AssemblyPanel(document: document).disabled(document.isFixed)
            case .parts: PartsPanel(document: document).disabled(document.isFixed)
            case .conversation: ConversationPanel(document: document)
            case .history: HistoryPanel(document: document)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .sheet(isPresented: Bindable(app).showsThings) { ThingsPage(document: document).environment(app) }
        .onDisappear { app.showsThings = false }
    }
}
