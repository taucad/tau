import SwiftUI

/// What is open, all projects, or the start of something new, with the list of projects at its side. On a wide screen
/// the list stands beside it. On a phone it lies underneath, and what is open moves aside to show it.
struct HomeScreen: View {
    @Environment(AppModel.self) private var app
    @State private var room: CGFloat = 0
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.accessibilityReduceMotion) private var isCalm

    // CUSTOM: the system's split view lies glass over the model, and its swipes would take the drags that turn it.
    var body: some View {
        @Bindable var app = app
        // One view for both widths, so that turning a large phone does not start it again.
        SlideOver(
            isOpen: $app.isDrawerOpen, isEnabled: !isWide,
            // Over a model a drag turns it, so there only the edge of the screen opens the list.
            opensAnywhere: app.document == nil, closeLabel: "Close the list"
        ) {
            ProjectList(isBeside: false)
        } content: {
            HStack(spacing: 0) {
                if isWide, showsList {
                    ProjectList(isBeside: true)
                        .frame(width: Theme.sideWidth)
                        .background(Theme.side)
                        .transition(.move(edge: .leading))
                    Divider().ignoresSafeArea()
                }
                screen
            }
        }
        .animation(isCalm ? nil : Theme.quick, value: showsList)
        .overlay { ProjectFlight(side: isWide && showsList ? Theme.sideWidth + 1 : 0) }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { room = $0 }
        .onChange(of: isWide ? showsList : app.isDrawerOpen, initial: true) { app.isListShown = $1 }
        // On a phone a panel is a sheet, which would cover the list.
        .onChange(of: app.isDrawerOpen) { if $1, !isWide, app.panel != .conversation { app.panel = nil } }
        .sheet(isPresented: $app.showsSettings, onDismiss: { app.settingsPage = nil }) { SettingsScreen(isWide: isWide) }
        .sheet(item: $app.projectInSettings) { ProjectSettings(id: $0.id) }
        .sheet(isPresented: $app.showsExamples) { ExamplesScreen() }
        .problemAlert(isOn: !app.showsSettings && app.projectInSettings == nil)
    }

    private var screen: some View {
        NavigationStack {
            Group {
                if let document = app.document {
                    ProjectScreen(document: document).id(document.id)
                } else if app.opening != nil || !app.isLoaded {
                    Theme.canvas.ignoresSafeArea()
                } else if app.isAtProjects {
                    ProjectsPage(isBesideList: isWide && showsList)
                } else {
                    NewProject()
                }
            }
            .toolbar {
                if !isWide || !showsList {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Show projects", systemImage: isWide ? "sidebar.left" : "line.3.horizontal", action: showList)
                    }
                }
            }
        }
    }

    private var isWide: Bool { width == .regular }

    // MARK: - Beside

    /// A panel, the model and the projects need the width of an iPad on its side.
    private var isCrowded: Bool {
        room < 1060 && app.document != nil && (app.panel == .parameters || app.panel == .parts)
    }
    private var showsList: Bool { app.showsProjects && !isCrowded }

    private func showList() {
        if isWide, isCrowded { app.panel = nil }
        if isWide { app.showsProjects = true } else { app.isDrawerOpen = true }
    }
}

/// The start of something new, and all there is before the first project: the name, a few things to ask for and the bar
/// to ask in.
struct NewProject: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.gap) {
                // At its own size, where every pixel of it is two points. It is this screen's title.
                Wordmark(height: Wordmark.large)
                    .padding(.bottom, Theme.gap)
                Text("Describe a thing. Get a model you can turn, resize and print.")
                    .font(.title2.weight(.semibold))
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
