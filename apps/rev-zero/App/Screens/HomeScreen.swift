import RevZeroCore
import SwiftUI

/// What is open, all projects, or the start of something new, with the list of projects at its side. On a wide screen
/// the list stands beside it. On a narrow one it lies underneath, and what is open moves aside to show it.
struct HomeScreen: View {
    @Environment(AppModel.self) private var app
    @State private var room = CGSize.zero
    @State private var isAtTop = false
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.accessibilityReduceMotion) private var isCalm

    // CUSTOM: the system's split view lies glass over the model, and its swipes would take the drags that turn it.
    var body: some View {
        #if DEBUG
        let _ = Stress.laysOut("home", Self._printChanges)
        #endif
        @Bindable var app = app
        // One view for both, so that a window which changes its size does not start it again.
        SlideOver(
            isOpen: $app.isDrawerOpen,
            // A thread is a screen of its own there, and the same drag goes back from it.
            isEnabled: !isWide && !(app.isAtSessions && !shares.isPanelBeside),
            // Over a model a drag turns it, so there only the edge of the screen opens the list.
            opensAnywhere: app.document == nil, closeLabel: "Close the list"
        ) {
            ProjectList(isBeside: false)
        } content: {
            HStack(spacing: 0) {
                if isWide, showsList {
                    Group {
                        // While a session is open at the right, the tree it belongs to stands here in place of the projects.
                        if app.session != nil, let team = app.agent.team {
                            SessionsSide(team: team)
                        } else {
                            ProjectList(isBeside: true)
                        }
                    }
                    .frame(width: Theme.sideWidth)
                    .background(Theme.side)
                    .transition(.move(edge: .leading))
                    Divider().ignoresSafeArea()
                }
                screen
            }
        }
        .animation(isCalm ? nil : Theme.quick, value: showsList)
        .environment(\.window, room)
        .environment(\.isAtTop, isAtTop)
        .environment(\.isPanelBeside, shares.isPanelBeside)
        .onChange(of: app.asked) {
            guard app.asked == .list else { return }
            app.asked = nil
            if app.isDrawerOpen { app.isDrawerOpen = false } else if showsList { app.showsProjects = false } else { showList() }
        }
        // Never with a fade: the photos would take no touch.
        .overlay { if let tray = app.photoTray { PhotoDrawer(tray: tray).transition(.move(edge: .bottom)) } }
        .overlay { ProjectFlight(side: isWide && showsList ? Theme.sideWidth + 1 : 0) }
        .overlay { if app.links.isReading { ReadingLink().transition(.opacity) } }
        .animation(Theme.quick, value: app.links.isReading)
        .background {
            Color.clear
                .onGeometryChange(for: CGSize.self) { $0.size } action: {
                    Loops.note("window", "\($0)")
                    room = $0
                }
                .onGeometryChange(for: Bool.self) { $0.safeAreaInsets.top == 0 } action: { isAtTop = $0 }
                // The keyboard makes no window smaller, and must not move what stands beside the model.
                .ignoresSafeArea(.keyboard)
        }
        .onChange(of: isWide ? showsList : app.isDrawerOpen, initial: true) { app.isListShown = $1 }
        // On a phone a panel is a sheet, which would cover the list.
        .onChange(of: app.isDrawerOpen) { if $1, !isWide, app.panel != .conversation { app.panel = nil } }
        .onChange(of: app.account.isSignedIn) { if !$1 { app.gitHub.forget(); app.gitHubProjects.forget(); app.gitHubKeys.forget() } }
        .modifier(SaysAnswers())
        // On a Mac a sheet is built before it is given what is around it, so each is handed the app (DESIGN.md).
        .sheet(isPresented: $app.showsSettings, onDismiss: { app.settingsPage = nil }) { SettingsScreen(isWide: isWide).environment(app) }
        .sheet(item: $app.projectInSettings) { ProjectSettings(id: $0.id).environment(app) }
        .sheet(item: $app.reportsInSight) { ReportsSheet(place: $0).environment(app) }
        .modifier(AsksAboutSession())
        .problemAlert(isOn: !app.showsSettings && app.projectInSettings == nil && app.reportsInSight == nil && !app.showsNeeded && app.document?.check.showsFindings != true && !app.isComparing)
    }

    private var screen: some View {
        // Where there is room beside the model, sessions stand there and are no screens.
        NavigationStack(path: Binding(get: { shares.isPanelBeside ? [] : app.sessionScreens }, set: { if !shares.isPanelBeside { app.sessionScreens = $0 } })) {
            Group {
                if let document = app.document {
                    ProjectScreen(document: document, left: hasListButton ? .one : .none).id(document.id)
                } else if app.opening != nil || !app.isLoaded {
                    Theme.canvas.ignoresSafeArea()
                } else if app.isAtProjects {
                    ProjectsPage(isBesideList: isWide && showsList)
                } else if app.isAtExamples {
                    ExamplesPage()
                } else if app.isAtArtifacts {
                    ArtifactsPage()
                } else {
                    // Another start of something new is another bar, with nothing of the one before.
                    NewProject().id(ObjectIdentifier(app.agent))
                }
            }
            .modifier(SessionScreens())
            .toolbar {
                if hasListButton {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(action: showList) {
                            Label { Text("Show projects") } icon: { if isWide { Image(systemName: "sidebar.left") } else { Image("ListLines") } }
                        }
                    }
                }
            }
        }
    }

    // MARK: - Beside

    /// What stands beside the model. The rule is in the core (`columns`).
    private var shares: Columns {
        let hasPanel = app.document != nil && (app.isAtSessions || app.panel == .parameters || app.panel == .parts || app.panel == .history || app.panel == .bench)
        // Before the first layout only the system's word says how wide it will be.
        guard room != .zero else { return Columns(list: width == .regular ? .beside : .beneath, isPanelBeside: width == .regular) }
        return columns(width: UInt32(max(room.width, 0)), height: UInt32(max(room.height, 0)), hasPanel: hasPanel)
    }
    private var isWide: Bool { shares.list != .beneath }
    private var isCrowded: Bool { shares.list == .waiting }
    private var showsList: Bool { app.showsProjects && shares.list == .beside }
    /// The list has a button of its own to go away with.
    private var hasListButton: Bool { !isWide || !showsList }

    private func showList() {
        if isWide, isCrowded {
            app.closeSessions()
            if app.panel != .conversation { app.panel = nil }
        }
        if isWide { app.showsProjects = true } else { app.isDrawerOpen = true }
    }
}
