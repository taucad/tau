import RevZeroCore
import SwiftUI

/// One model, full screen, with everything else a tap away.
struct ProjectScreen: View {
    let document: ModelDocument
    /// What stands in the row over the model. The core says it (`top_rows`), and `HomeScreen` puts the button at the left there.
    let row: ModelRow
    @Environment(AppModel.self) private var app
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
        model
        .background(Theme.canvas)
        .animation(Theme.quick, value: app.panel)
        .animation(Theme.quick, value: app.isAtSessions)
        .animation(Theme.quick, value: document.keeper.question)
        // Only the history shows how to come back from a look.
        .onChange(of: app.panel) { old, _ in if old == .history { Task { await document.look(at: nil) } } }
        .onChange(of: app.asked, initial: true) { if let act = app.asked, answer(act) { app.asked = nil } }
        .navigationTitle(document.about.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        .barTitle(between: row.hasListButton ? .one : .none, and: actionsSide(actions: row.actions)) { title }
        // One sheet for every panel, so its buttons change what is in it and it stays up.
        .sheet(isPresented: Binding(get: { isCovered }, set: { if !$0, isCovered { app.panel = nil } })) { PanelSheet(document: document).environment(app).environment(\.isInPanelSheet, true).preferredColorScheme(isRoomOpen ? .dark : app.appearance.scheme) }
        .showsChecks(of: document, here: !isCovered)
        .followsChecks(of: document)
        .stopsBench(of: document)
        .sheet(item: $exported) { ShareSheet(file: $0.url) }
        .toolbarColorScheme(scheme, for: .navigationBar)
        .onChange(of: wayBack) { old, new in
            guard let new else { return app.wayBack.land() }
            if old != nil, !isStill { app.wayBack.fly(to: new, scheme: scheme) }
        }
        .onChange(of: isCovered) { app.wayBack.isPanelLeaving = false }
        .onChange(of: app.isInRoom, initial: true) { if app.isInRoom { enterRoom() } else { leaveRoom() } }
        .onChange(of: isRoomOpen && app.isInRoom) { offerRoomPicture() }
        .onChange(of: isRoomOpen, initial: true) { app.isRoomOpen = $1 }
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
        // Not in the row, which is gone when a check ends by itself.
        .onChange(of: document.check.problem) {
            guard let problem = document.check.problem else { return }
            app.problem = problem
            document.check.problem = nil
        }
        .onChange(of: visit?.room.problem) { if let problem = visit?.room.problem { app.problem = problem } }
        .onDisappear { (app.roomPicture, app.isRoomOpen) = (nil, false) }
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
            if let visit { RoomLayer(visit: visit, document: document, bottomInset: covered, listsParts: listsParts).allowsHitTesting(isRoomOpen) }
            if let renderer = app.renderer {
                ModelView(
                    document: document, renderer: renderer, lines: app.showsLines, grid: app.showsGrid,
                    isAway: visit?.needsViewer == false, isPictured: app.peek?.project == document.id,
                    viewpoint: viewpoint, onSight: { [document] in document.isInSight = true }, bottomInset: covered, listsParts: listsParts
                )
                .overlay { HandWords(desk: document.trial).allowsHitTesting(false) }
                .overlay { PartNameTag(desk: document.trial, listsParts: listsParts, hasResult: document.check.isShown || document.sight?.cut != nil).allowsHitTesting(false) }
                .overlay { CheckMark(desk: document.check).allowsHitTesting(false) }
                .ignoresSafeArea()
                .opacity(viewerOpacity)
                .animation(isLeaving ? Theme.quick : nil, value: isLeaving)
                .onDisappear { document.isInSight = false }
                .allowsHitTesting(!isRoomOpen)
                .accessibilityHidden(isTalking || isRoomOpen)
            }
            // A project without a model has a viewer with nothing in it, and a room has a camera picture.
            if document.isEmpty, !document.hasModel, !app.agent.isWorking, !isTalking, !isRoomOpen {
                Filled(.nothing, or: Vacancy("Nothing here yet", symbol: "cube", words: "Say what you want to make.")) {}
                    .allowsHitTesting(false)
            }
            if isTalking {
                ConversationPanel(document: document)
                    .environment(\.colorScheme, scheme)
                    .transition(.opacity)
                    .accessibilityAction(.escape) { app.panel = nil }
            }
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: {
            Loops.note("page", "\($0)")
            size = $0
        }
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
            if showsCheck { CheckRow(check: document.check) }
            if offersTrial { TrialBar(desk: document.trial) }
            AgentBar(placeholder: document.isEmpty ? "Describe it" : "Ask for a change", actions: AgentBar.panels(of: app))
        }
    }

    /// Over the bar there is one thing at a time, and the way back to the whole model and a question come first.
    private var offersTrial: Bool { canTry && !document.check.isOn }

    private var showsCheck: Bool {
        document.check.isOn && document.keeper.question == nil && !isTalking && !app.isInRoom && (document.isolated.isEmpty || document.check.isShown)
    }

    /// For the menu under the name. `app.check` asks the rule once more. All of its facts are not read here, because some of them
    /// change with every step of a slider, and this whole screen would be laid out again each time.
    private var check: ((ProjectStudy.ID?) -> Void)? {
        guard document.check.isOffered, !document.check.isOn, !document.trial.isOn, document.hasModel, document.isolated.isEmpty,
              document.keeper.question == nil, !document.isFixed, !app.isInRoom else { return nil }
        return { app.check($0) }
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

    /// The parts list is on the screen, over the model or beside it.
    private var listsParts: Bool { app.panel == .parts && !(isPanelBeside && app.isAtSessions && app.agent.team != nil) }
    private var isCovered: Bool { app.panel != nil && !isTalking && !isPanelBeside }
    /// The conversation lies over the model on every screen.
    private var isTalking: Bool { app.panel == .conversation }

    /// Where the button stands that leads back from parts shown alone. The conversation covers the model, and with it the button.
    private var wayBack: WayBack.Place? {
        if document.isolated.isEmpty || isTalking { return nil }
        let isInPanel = isCovered ? !app.wayBack.isPanelLeaving : isPanelBeside && app.panel != nil && !app.isAtSessions
        return isInPanel ? .panel : .bar
    }

    /// For the menu under the name, while gravity can be turned on.
    private var turnOnGravity: (() -> Void)? {
        guard canTry, !document.trial.isOn else { return nil }
        return { document.turnOnGravity() }
    }

    private var title: some View {
        ProjectTitle(
            document: document, visit: isRoomOpen && !isTalking ? visit : nil, isBusy: isExporting,
            showSettings: {
                // On a phone the panel is a sheet too, and there is room for one.
                if isCovered { app.panel = nil }
                app.projectInSettings = document.about
            },
            export: export,
            exportChecked: exportChecked,
            turnOnGravity: turnOnGravity,
            check: check,
            goToRoom: row.roomInMenu ? { app.isInRoom = true } : nil,
            hasChanges: row.changesInMenu
        )
        .environment(app)
        .environment(\.colorScheme, scheme)
        .opacity(isLeaving ? 0 : 1)
        .animation(Theme.quick, value: isLeaving)
    }

    /// What stands at the right of the title: what acts on the model, and nothing of the panel beside it. `row` says which.
    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        if row.actions == .sessions, let team {
            ToolbarItem(placement: .topBarTrailing) { SessionsButton(team: team) }
        }
        if row.actions == .inRoom {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Place again", systemImage: "viewfinder") { if let visit, let camera = visit.camera { visit.room.placeAgain(with: camera) } }
            }
        }
        if row.actions == .changes || row.actions == .changesAndRoom {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Undo", systemImage: "arrow.uturn.backward") { Task { await document.undo() } }.disabled(!document.canUndo)
                Button("Redo", systemImage: "arrow.uturn.forward") { Task { await document.redo() } }.disabled(!document.canRedo)
            }
        }
        if [.changesAndRoom, .room, .inRoom].contains(row.actions) {
            ToolbarSpacer(.fixed, placement: .topBarTrailing)
            ToolbarItem(placement: .topBarTrailing) {
                Toggle(isOn: Binding(get: { app.isInRoom }, set: { app.isInRoom = $0 })) { // NATIVE: filled while it is on
                    if app.isInRoom, !isRoomOpen { Wheel() } else { Label("See it in the room", systemImage: "arkit") }
                }
                .accessibilityLabel("See it in the room")
                .disabled(!document.hasModel && !app.isInRoom)
            }
        }
    }

    private var team: Team? { app.agent.team.flatMap { $0.project == document.id && !document.about.chat.isEmpty ? $0 : nil } }

    /// What a menu or a key asks of this screen. False when it is for something else on it.
    private func answer(_ act: Act) -> Bool {
        switch act {
        case .fit: viewpoint.fit()
        case .share: export(.threeMf)
        // As everything about the parameters it is taken back by one step of undo.
        case .resetParameters: document.resetParameters()
        default: return false
        }
        return true
    }

    private func export(_ format: ExportFormat) {
        export { try await ExportedFile.write(data: document.export(format), name: document.about.name, format: format) }
    }

    /// The model with its checks.
    private func exportChecked() { export { try await ExportedFile.checked(document) } }

    private func export(_ write: @escaping () async throws -> ExportedFile) {
        isExporting = true
        Task {
            defer { isExporting = false }
            do {
                exported = try await write()
            } catch {
                app.problem = message(for: error)
            }
        }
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
        .showsChecks(of: document)
        .onChange(of: app.panel, initial: true) { last = panel }
        // Pulled up it hides the model, and with it the part that was tapped.
        .onChange(of: document.isolated) { if !document.isolated.isEmpty { height = .medium } }
        .presentationDetents([.medium, .large], selection: $height)
        .presentationBackgroundInteraction(.enabled(upThrough: .medium))
        .presentationContentInteraction(.scrolls)
    }
}
