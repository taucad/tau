import RevZeroCore
import SwiftUI

/// The window: the projects at the left, what is open in the middle, and at the right what there is to know about it. All
/// three are the system's own, with its sidebar, its toolbar and its inspector.
struct MacHome: View {
    @Environment(AppModel.self) private var app
    @State private var room = CGSize.zero

    var body: some View {
        @Bindable var app = app
        NavigationSplitView(columnVisibility: Binding(get: { app.showsProjects ? .all : .detailOnly }, set: { app.showsProjects = $0 != .detailOnly })) { // NATIVE
            MacSidebar()
                .scrollEdgeEffectStyle(.soft, for: .all)
                .navigationSplitViewColumnWidth(min: Theme.page.listLeast, ideal: 250, max: Theme.page.listMost)
        } detail: {
            NavigationStack { screen.fadesAtHead().toolbarBackgroundVisibility(.hidden, for: .windowToolbar) } // NATIVE
                .systemWordsInside(on: .page)
        }
        // The field to search in belongs to the window, and stands over the rows of the sidebar.
        .systemWordsInside(on: .rows)
        .textFits(room.width)
        .environment(\.window, room)
        .environment(\.isPanelBeside, true)
        .overlay { if app.links.isReading { ReadingLink().transition(.opacity) } }
        .animation(Theme.quick, value: app.links.isReading)
        .onGeometryChange(for: CGSize.self) { $0.size } action: { room = $0 }
        .onChange(of: app.showsProjects, initial: true) { app.isListShown = $1 }
        .onChange(of: app.account.isSignedIn) { if !$1 { app.gitHub.forget(); app.gitHubProjects.forget(); app.gitHubKeys.forget() } }
        .modifier(SaysAnswers())
        .modifier(OpensSettings())
        .sheet(item: $app.projectInSettings) { ProjectSettings(id: $0.id).environment(app).frame(minWidth: Theme.page.sheetWidth, minHeight: Theme.page.sheetHeight) }
        .sheet(item: $app.reportsInSight) { ReportsSheet(place: $0).environment(app).frame(minWidth: Theme.page.sheetWidth, minHeight: Theme.page.sheetHeight) }
        .problemAlert(isOn: app.projectInSettings == nil && app.reportsInSight == nil && !app.isComparing)
        // A window that is too narrow for what opens in it grows.
        .frame(minWidth: CGFloat(windowLeast(hasList: app.showsProjects, hasPanel: hasPanel)), minHeight: Theme.page.windowHeight)
    }

    private var hasPanel: Bool { app.document != nil && (app.panel != nil || app.isAtSessions) }

    @ViewBuilder private var screen: some View {
        if let document = app.document {
            MacProject(document: document).id(document.id)
        } else {
            // As in `MacProject`: the window keeps the room for a page, and what is on it has no say.
            page.frame(minWidth: 0, maxWidth: .infinity)
        }
    }

    @ViewBuilder private var page: some View {
        if app.opening != nil || !app.isLoaded {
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
