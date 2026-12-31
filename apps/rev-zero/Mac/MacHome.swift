import RevZeroCore
import SwiftUI

/// The window: the projects at the left, what is open in the middle, and at the right what there is to know about it. All
/// three are the system's own, with its sidebar, its toolbar and its inspector.
struct MacHome: View {
    @Environment(AppModel.self) private var app
    @State private var room = CGSize.zero
    static let tried = UserDefaults.standard.string(forKey: "try") ?? ""

    var body: some View {
        @Bindable var app = app
        NavigationSplitView(columnVisibility: Binding(get: { showsList ? .all : .detailOnly }, set: { app.showList($0 != .detailOnly) })) { // NATIVE
            MacSidebar()
                .scrollEdgeEffectStyle(.soft, for: .all)
                .navigationSplitViewColumnWidth(min: Theme.page.listLeast, ideal: 250, max: Theme.page.list)
        } detail: {
            if Self.tried.contains("stack-frame") {
                NavigationStack { screen.fadesAtHead().toolbarBackgroundVisibility(.hidden, for: .windowToolbar) } // NATIVE
                    .systemWordsInside(on: .page)
                    .frame(minWidth: 240, maxWidth: .infinity)
            } else if Self.tried.contains("column") {
                NavigationStack { screen.fadesAtHead().toolbarBackgroundVisibility(.hidden, for: .windowToolbar) } // NATIVE
                    .systemWordsInside(on: .page)
                    .navigationSplitViewColumnWidth(min: 240, ideal: 600)
            } else {
                NavigationStack { screen.fadesAtHead().toolbarBackgroundVisibility(.hidden, for: .windowToolbar) } // NATIVE
                    .systemWordsInside(on: .page)
            }
        }
        // The field to search in belongs to the window, and stands over the rows of the sidebar.
        .systemWordsInside(on: .rows)
        .textFits(Self.tried.contains("same-text") ? 1_280 : room.width)
        .environment(\.window, room)
        .environment(\.isPanelBeside, true)
        .environment(\.panelMost, panelMost)
        .overlay { if app.links.isReading { ReadingLink().transition(.opacity) } }
        .animation(Theme.quick, value: app.links.isReading)
        .onGeometryChange(for: CGSize.self) { $0.size } action: { room = $0 }
        .onChange(of: showsList, initial: true) { app.isListShown = $1 }
        .onChange(of: app.account.isSignedIn) { if !$1 { app.gitHub.forget(); app.gitHubProjects.forget(); app.gitHubKeys.forget() } }
        .modifier(SaysAnswers())
        .modifier(OpensSettings())
        .sheet(item: $app.projectInSettings) { ProjectSettings(id: $0.id).environment(app).frame(minWidth: Theme.page.sheetWidth, minHeight: Theme.page.sheetHeight) }
        .sheet(item: $app.reportsInSight) { ReportsSheet(place: $0).environment(app).frame(minWidth: Theme.page.sheetWidth, minHeight: Theme.page.sheetHeight) }
        .problemAlert(isOn: app.projectInSettings == nil && app.reportsInSight == nil && !app.isComparing)
    }

    private var hasPanel: Bool { app.document != nil && (app.panel != nil || app.isAtSessions) }
    /// In a narrow window it waits while a panel is open, as on an iPad (`list_has_room` in the core).
    private var showsList: Bool { app.showsProjects && (room == .zero || listHasRoom(width: UInt32(room.width), hasPanel: hasPanel)) }

    /// How wide the panel can be drawn, so that the three never need more than the window has.
    private var panelMost: CGFloat {
        room == .zero ? Theme.panelWidth : CGFloat(RevZeroCore.panelMost(width: UInt32(room.width), hasList: showsList))
    }

    @ViewBuilder private var screen: some View {
        if let document = app.document {
            MacProject(document: document).id(document.id)
        } else if app.opening != nil || !app.isLoaded {
            Theme.canvas.ignoresSafeArea()
        } else if app.isAtProjects {
            ProjectsPage(isBesideList: true)
        } else if app.isAtExamples {
            ExamplesPage()
        } else if app.isAtArtifacts {
            ArtifactsPage()
        } else {
            NewProject().id(ObjectIdentifier(app.agent))
        }
    }
}

extension EnvironmentValues {
    @Entry var panelMost: CGFloat = 360
}

extension AppModel {
    func showList(_ shows: Bool) {
        // Whoever asks for the list while it waits gets it in the place of the panel.
        if shows, showsProjects, !isListShown {
            closeSessions()
            panel = nil
        }
        showsProjects = shows
    }
}

/// The app asks for its settings by a flag, and here they are a window of the system's.
private struct OpensSettings: ViewModifier {
    @Environment(AppModel.self) private var app
    @Environment(\.openSettings) private var openSettings

    func body(content: Content) -> some View {
        content.onChange(of: app.showsSettings) {
            guard app.showsSettings else { return }
            app.showsSettings = false
            openSettings()
        }
    }
}

/// The settings in their own window: the parts at the left, as in the system's.
struct MacSettings: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        @Bindable var app = app
        NavigationSplitView { // NATIVE
            List(selection: Binding(get: { app.settingsPage ?? .account }, set: { app.settingsPage = $0 })) {
                Label("Account", systemImage: SettingsPage.account.symbol).systemWords(on: .rows).tag(SettingsPage.account)
                ForEach(SettingsPage.groups(in: app), id: \.self) { group in
                    Section { ForEach(group) { Label($0.title, systemImage: $0.symbol).systemWords(on: .rows).tag($0) } }
                }
            }
            // The window of the settings does not ask for the width of a column.
            .frame(minWidth: 240)
            .navigationSplitViewColumnWidth(min: 240, ideal: 250, max: 320)
            .toolbar(removing: .sidebarToggle)
        } detail: {
            let open = app.settingsPage ?? .account
            NavigationStack { open.content.page(open.title).fadesAtHead() }.id(open)
        }
        .systemWordsInside(on: .page)
        .frame(minWidth: 750, idealWidth: 850, minHeight: 480, idealHeight: 600)
        .problemAlert()
    }
}
