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
        let rows = rows
        let (isWide, showsList, isPanelBeside) = (rows.columns.list != .beneath, rows.list != nil, rows.columns.isPanelBeside)
        // One view for both, so that a window which changes its size does not start it again.
        SlideOver(
            isOpen: $app.isDrawerOpen,
            // A thread is a screen of its own there, and the same drag goes back from it.
            isEnabled: !isWide && !(app.isAtSessions && !isPanelBeside),
            // Over a model a drag turns it, so there only the edge of the screen opens the list.
            opensAnywhere: app.document == nil, closeLabel: "Close the list"
        ) {
            ProjectList(isBeside: false)
        } content: {
            HStack(spacing: 0) {
                if showsList {
                    Group {
                        // While a session is open at the right, the tree it belongs to stands here in place of the projects.
                        if rows.listHasSessions, let team = app.agent.team {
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
                screen(rows)
                // Outside the model's stack, or the system's bar would go on over it and leave it a second row (D1110).
                if rows.panel != nil, let document = app.document {
                    Divider().ignoresSafeArea()
                    PanelColumn(document: document, beside: rows.beside)
                        .id(document.id)
                        .transition(isCalm ? .opacity : .move(edge: .trailing))
                }
            }
        }
        .animation(isCalm ? nil : Theme.quick, value: showsList)
        .animation(Theme.quick, value: rows.panel != nil)
        .environment(\.window, room)
        .environment(\.isAtTop, isAtTop)
        .environment(\.isPanelBeside, isPanelBeside)
        .onChange(of: app.asked) {
            guard app.asked == .list else { return }
            app.asked = nil
            if app.isDrawerOpen { app.isDrawerOpen = false } else if showsList { app.showsProjects = false } else { showList(rows.columns.list) }
        }
        // Never with a fade: the photos would take no touch.
        .overlay { if let tray = app.photoTray { PhotoDrawer(tray: tray).transition(.move(edge: .bottom)) } }
        .overlay { ProjectFlight(side: showsList ? Theme.sideWidth + 1 : 0) }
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

    private func screen(_ rows: TopRows) -> some View {
        let isPanelBeside = rows.columns.isPanelBeside
        let isWide = rows.columns.list != .beneath
        // Where there is room beside the model, sessions stand there and are no screens.
        return NavigationStack(path: Binding(get: { isPanelBeside ? [] : app.sessionScreens }, set: { if !isPanelBeside { app.sessionScreens = $0 } })) {
            Group {
                if let document = app.document {
                    ProjectScreen(document: document, row: rows.model).id(document.id)
                } else if app.opening != nil || !app.isLoaded {
                    Theme.canvas.ignoresSafeArea()
                } else if app.isAtProjects {
                    ProjectsPage(isBesideList: rows.list != nil)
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
                // The list has a button of its own to go away with.
                if rows.model.hasListButton {
                    ToolbarItem(placement: .topBarLeading) {
                        Button { showList(rows.columns.list) } label: {
                            Label { Text("Show projects") } icon: { if isWide { Image(systemName: "sidebar.left") } else { Image("ListLines") } }
                        }
                    }
                }
            }
        }
    }

    // MARK: - Columns

    /// Which columns there are, and what stands in the row of the model. The rule is in the core (`top_rows`).
    private var rows: TopRows {
        let (document, team) = (app.document, app.agent.team)
        // Before the first layout only the system's word says how wide it will be.
        let size = room != .zero ? room : width == .regular ? CGSize(width: 1366, height: 1024) : CGSize(width: 393, height: 852)
        return topRows(width: UInt32(max(size.width, 0)), height: UInt32(max(size.height, 0)), on: OpenNow(
            panel: document == nil ? nil : app.panel,
            trail: document == nil || team == nil ? 0 : UInt32(app.trail.count),
            isSessionInFront: app.session != nil,
            wantsList: app.showsProjects,
            inRoom: app.isInRoom,
            isRoomOpen: app.isRoomOpen,
            hasRoom: RoomCamera.isSupported,
            hasSessions: team.map { $0.project == document?.id && !$0.sessions(of: 0).isEmpty } ?? false
        ))
    }

    private func showList(_ place: ListPlace) {
        // The panel has the width that the list needs.
        if place == .waiting {
            app.closeSessions()
            if app.panel != .conversation { app.panel = nil }
        }
        if place != .beneath { app.showsProjects = true } else { app.isDrawerOpen = true }
    }
}
