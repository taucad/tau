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
        // Never with a fade: the photos would take no touch.
        .overlay { if let tray = app.photoTray { PhotoDrawer(tray: tray).transition(.move(edge: .bottom)) } }
        .overlay { ProjectFlight(side: isWide && showsList ? Theme.sideWidth + 1 : 0) }
        .overlay { if app.links.isReading { ReadingLink().transition(.opacity) } }
        .animation(Theme.quick, value: app.links.isReading)
        .background {
            Color.clear
                .onGeometryChange(for: CGSize.self) { $0.size } action: { room = $0 }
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
        .modifier(RenamesSession())
        .problemAlert(isOn: !app.showsSettings && app.projectInSettings == nil && app.reportsInSight == nil && app.document?.check.showsFindings != true)
    }

    private var screen: some View {
        // Where there is room beside the model, sessions stand there and are no screens.
        NavigationStack(path: Binding(get: { shares.isPanelBeside ? [] : app.sessionScreens }, set: { if !shares.isPanelBeside { app.sessionScreens = $0 } })) {
            Group {
                if let document = app.document {
                    ProjectScreen(document: document).id(document.id)
                } else if app.opening != nil || !app.isLoaded {
                    Theme.canvas.ignoresSafeArea()
                } else if app.isAtProjects {
                    ProjectsPage(isBesideList: isWide && showsList)
                } else if app.isAtExamples {
                    ExamplesPage()
                } else {
                    // Another start of something new is another bar, with nothing of the one before.
                    NewProject().id(ObjectIdentifier(app.agent))
                }
            }
            .modifier(SessionScreens())
            .toolbar {
                if !isWide || !showsList {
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
        let hasPanel = app.document != nil && (app.isAtSessions || app.panel == .parameters || app.panel == .parts || app.panel == .history)
        // Before the first layout only the system's word says how wide it will be.
        guard room != .zero else { return Columns(list: width == .regular ? .beside : .beneath, isPanelBeside: width == .regular) }
        return columns(width: UInt32(max(room.width, 0)), height: UInt32(max(room.height, 0)), hasPanel: hasPanel)
    }
    private var isWide: Bool { shares.list != .beneath }
    private var isCrowded: Bool { shares.list == .waiting }
    private var showsList: Bool { app.showsProjects && shares.list == .beside }

    private func showList() {
        if isWide, isCrowded {
            app.closeSessions()
            if app.panel != .conversation { app.panel = nil }
        }
        if isWide { app.showsProjects = true } else { app.isDrawerOpen = true }
    }
}

/// Over what was open, while the project that a link names is on its way.
private struct ReadingLink: View {
    @Environment(AppModel.self) private var app

    // CUSTOM: the system's alert has no sign of progress, and one that closes by itself can take the next one with it.
    var body: some View {
        VStack(spacing: Theme.gap) {
            ProgressView("Opening the link") // NATIVE
            Button("Cancel") { app.links.cancel() }.frame(minWidth: Theme.target, minHeight: Theme.target)
        }
        .padding(Theme.pad)
        .glassEffect(.regular, in: .rect(cornerRadius: Theme.cardRadius)) // NATIVE: Liquid Glass
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
    }
}

/// VoiceOver reads an answer when it comes, wherever it is on the screen. In a conversation the voice says it.
private struct SaysAnswers: ViewModifier {
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        content.onChange(of: said) { if let said { AccessibilityNotification.Announcement(said).post() } }
    }

    private var said: String? {
        guard !app.agent.isWorking, !app.conversation.isOn, !app.agent.needsPermission else { return nil }
        let words = app.agent.problem ?? app.agent.reply.spoken
        return words.isEmpty ? nil : words
    }
}

/// The start of something new, and all there is before the first project: the name, a few things to ask for and the bar
/// to ask in.
struct NewProject: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.isLow) private var isLow

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.gap) {
                // At its own size, where every pixel of it is two points, or at half of it. It is this screen's title.
                Wordmark(height: isLow ? Wordmark.large / 2 : Wordmark.large)
                    .padding(.bottom, Theme.gap)
                Text("Describe a thing. Get a model you can turn, resize and print.")
                    .styled(.title)
                    .padding(.bottom, Theme.gap)
                starters
            }
            .padding(Theme.pad)
            .frame(maxWidth: 560)
            // One column in the middle of a wide screen.
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.canvas)
        .navigationTitle("")
        .toolbarTitleDisplayMode(.inline)
        .safeAreaBar(edge: .bottom) { AgentBar(placeholder: textSize.isAccessibilitySize ? "Describe it" : "What do you want to make?") }
    }

    private var starters: some View {
        ForEach(app.content.pack.starters) { starter in
            Button { app.agent.send(starter.prompt) } label: {
                Label(starter.title, systemImage: starter.symbol)
                    .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                    .padding(Theme.pad)
                    .background(Theme.card, in: .rect(cornerRadius: Theme.cardRadius))
            }
            .buttonStyle(.plain)
            .disabled(app.agent.isWorking)
        }
    }
}
