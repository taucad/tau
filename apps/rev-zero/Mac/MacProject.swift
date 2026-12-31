import RevZeroCore
import SwiftUI
import UniformTypeIdentifiers

/// One model in the window, with its panels in the system's inspector.
struct MacProject: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @State private var viewpoint = Viewpoint()
    @State private var isRenaming = false
    @State private var isResetting = false
    @State private var name = ""

    var body: some View {
        ZStack {
            Theme.canvas.ignoresSafeArea()
            if let renderer = app.renderer {
                ModelView(
                    document: document, renderer: renderer, lines: app.showsLines, grid: app.showsGrid, viewpoint: viewpoint,
                    onSight: { [document] in document.isInSight = true }, bottomInset: ModelView.restInset + (document.check.isShown ? CheckRow.height : 0)
                )
                .overlay { HandWords(desk: document.trial).allowsHitTesting(false) }
                .overlay { CheckMark(desk: document.check).allowsHitTesting(false) }
                // Not under the inspector, or the model would not stand in the middle of what is seen.
                .ignoresSafeArea(edges: .vertical)
                .onDisappear { document.isInSight = false }
            }
            if document.isEmpty, !app.agent.isWorking {
                ContentUnavailableView("Nothing here yet", systemImage: "cube", description: Text("Say what you want to make.")).allowsHitTesting(false)
            }
        }
        .safeAreaBar(edge: .bottom) {
            VStack(spacing: 0) {
                WholeModelButton(document: document)
                if let question = document.keeper.question { OtherVersionCard(document: document, question: question).id(question.version) }
                if showsCheck { CheckRow(check: document.check) }
                if offersTrial { TrialBar(desk: document.trial) }
                AgentBar()
            }
        }
        // The window keeps the room for it (`window_least` in the core). What is in it has no say, or AppKit, which counts
        // the list twice, comes to no end and closes the app.
        .frame(minWidth: 0, maxWidth: .infinity)
        .inspector(isPresented: Binding(get: { hasInspector }, set: { if !$0, hasInspector { close() } })) { // NATIVE
            inspector
                // A list has a white of its own.
                .scrollContentBackground(.hidden)
                .background(Theme.canvas)
                .fadesAtHead()
                .inspectorColumnWidth(min: Theme.page.panelLeast, ideal: Theme.panelWidth, max: Theme.page.panelMost)
        }
        .navigationTitle(document.about.name)
        .navigationSubtitle(document.failure == nil ? document.idea ?? "" : "Not built")
        .toolbar { toolbar }
        .onChange(of: app.panel) { old, _ in if old == .history { Task { await document.look(at: nil) } } }
        .onChange(of: app.asked, initial: true) { if let act = app.asked, answer(act) { app.asked = nil } }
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
        .showsChecks(of: document)
        .followsChecks(of: document)
        .stopsBench(of: document)
        .alert("Rename project", isPresented: $isRenaming) {
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { app.rename(document, to: name) }
        }
        .confirmationDialog("Reset all parameters?", isPresented: $isResetting) {
            Button("Reset all", role: .destructive, action: document.resetParameters)
        } message: {
            Text("Every value goes back to what the model was made with.")
        }
    }

    /// Over the bar there is one thing at a time, and the way back to the whole model and a question come first.
    private var offersTrial: Bool { canTry && !document.check.isOn }

    private var showsCheck: Bool {
        document.check.isOn && document.keeper.question == nil && (document.isolated.isEmpty || document.check.isShown)
    }

    private var canTry: Bool {
        document.hasModel && document.isolated.isEmpty && document.keeper.question == nil
            && (document.trial.isOn || !document.isFixed)
    }

    // MARK: - Beside the model

    private var hasInspector: Bool { app.panel != nil || app.isAtSessions }
    private func close() {
        app.closeSessions()
        app.panel = nil
    }

    @ViewBuilder private var inspector: some View {
        if app.isAtSessions, let team = app.agent.team {
            SessionsColumn(team: team)
        } else if let panel = app.panel {
            PanelContent(panel: panel, document: document)
        }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            button(.undo, "arrow.uturn.backward")
            button(.redo, "arrow.uturn.forward")
        }
        ToolbarSpacer(.fixed, placement: .primaryAction)
        ToolbarItem(placement: .primaryAction) {
            Menu("Share", systemImage: "square.and.arrow.up") { // NATIVE
                ForEach(formats, id: \.title) { format in Button(format.title) { export(format.kind) } }
            }
            .disabled(actStands(act: .share, facts: app.actFacts) != .offered)
            .help("Save the model as a file")
        }
        ToolbarSpacer(.fixed, placement: .primaryAction)
        ToolbarItemGroup(placement: .primaryAction) {
            ForEach([Act.parameters, .parts, .conversation, .history] + (document.bench.isCircuit ? [.bench] : []), id: \.self) { act in
                Toggle(act.title, systemImage: symbol(of: act), isOn: Binding(get: { app.isOn(act) == true }, set: { _ in app.perform(act) }))
                    .help(tip(act))
                    .disabled(actStands(act: act, facts: app.actFacts) != .offered && app.isOn(act) != true)
            }
        }
    }

    private func button(_ act: Act, _ symbol: String) -> some View {
        Button(act.title, systemImage: symbol) { app.perform(act) }
            .disabled(actStands(act: act, facts: app.actFacts) != .offered)
            .help(tip(act))
    }

    private func symbol(of act: Act) -> String {
        switch act {
        case .parts: Panel.parts.symbol
        case .conversation: Panel.conversation.symbol
        case .history: Panel.history.symbol
        case .bench: Panel.bench.symbol
        default: Panel.parameters.symbol
        }
    }

    /// What a menu or a key asks of this screen.
    private func answer(_ act: Act) -> Bool {
        switch act {
        case .fit: viewpoint.fit()
        case .rename: (name, isRenaming) = (document.about.name, true)
        case .resetParameters: isResetting = true
        case .share: export(.threeMf)
        default: return false
        }
        return true
    }

    // MARK: - Files

    private var formats: [(title: String, kind: ExportFormat)] {
        [("For 3D printing (3MF)", .threeMf), ("For most other apps (STL)", .stl)]
            + (document.about.isExact ? [("For other CAD programs (STEP)", .step)] : [])
            + (document.hasFlatPattern ? [("For a sheet metal workshop (DXF)", .dxf)] : [])
            + [("For Apple’s viewers and AR (USDZ)", .usdz), ("For drawing and animation (OBJ)", .obj), ("For robot simulators (MuJoCo)", .mjcf)]
    }

    /// Made first and then saved where the person says, as every app on a Mac does.
    private func export(_ format: ExportFormat) {
        app.isSharing = true
        Task {
            defer { app.isSharing = false }
            do {
                let file = try await ExportedFile.write(data: try await document.export(format), name: document.about.name, format: format).url
                try await SavedFile.save(file)
            } catch {
                app.problem = message(for: error)
            }
        }
    }
}

enum SavedFile {
    /// Asks where a finished file goes, and puts it there.
    static func save(_ file: URL) async throws {
        let panel = NSSavePanel() // NATIVE
        panel.nameFieldStringValue = file.lastPathComponent
        if let type = UTType(filenameExtension: file.pathExtension) { panel.allowedContentTypes = [type] }
        guard await panel.begin() == .OK, let place = panel.url else { return }
        if FileManager.default.fileExists(atPath: place.path(percentEncoded: false)) { try FileManager.default.removeItem(at: place) }
        try FileManager.default.copyItem(at: file, to: place)
    }
}

/// Where a phone has a sheet with every way to hand a file on, a Mac saves it or shares it.
struct ShareSheet: View {
    let file: URL
    @Environment(\.dismiss) private var dismiss
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(spacing: Theme.gap) {
            // The file itself, to be dragged to a folder or into another app.
            VStack(spacing: Theme.gap) {
                Image(nsImage: NSWorkspace.shared.icon(forFile: file.path(percentEncoded: false)))
                    .resizable().frame(width: Theme.picture, height: Theme.picture)
                    .accessibilityHidden(true)
                Text(file.lastPathComponent).styled(.heading)
            }
            .contentShape(.rect)
            .dragsOut(file)
            .help("Drag it to a folder or into another app")
            HStack {
                Button("Cancel", role: .cancel) { dismiss() }
                ShareLink(item: file)
                Button("Save") {
                    Task {
                        do { try await SavedFile.save(file) } catch { app.problem = message(for: error) }
                        dismiss()
                    }
                }
                .keyboardShortcut(.defaultAction)
            }
        }
        .padding(Theme.pad * 2)
    }
}
