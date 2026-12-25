import SwiftUI

/// What is open, or the start of something new, with the list of projects at its side. On a wide screen the list stands
/// beside it. On a phone it lies underneath, and what is open moves aside to show it.
struct HomeScreen: View {
    @Environment(AppModel.self) private var app
    @State private var room: CGFloat = 0
    /// How far a finger has pulled the open screen back over the list.
    @State private var pull: CGFloat = 0
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.accessibilityReduceMotion) private var isCalm

    // CUSTOM: the system's split view lies glass over the model, and its swipes would take the drags that turn it.
    var body: some View {
        @Bindable var app = app
        HStack(spacing: 0) {
            if isWide, showsList {
                ProjectList(isBeside: true)
                    .frame(width: Theme.sideWidth)
                    .background(Theme.side)
                    .transition(.move(edge: .leading))
                Divider().ignoresSafeArea()
            }
            // One view for both, so that turning a large phone does not start it again.
            screen
                .accessibilityHidden(isDrawn)
                .overlay { if isDrawn { edge.transition(.opacity) } }
                .offset(x: isDrawn ? drawer + pull : 0)
        }
        .background(alignment: .leading) {
            if isDrawn {
                ProjectList(isBeside: false)
                    .frame(width: drawer)
                    .transition(.opacity)
            }
        }
        .background { Theme.side.opacity(isDrawn ? 1 : 0).ignoresSafeArea() }
        .background(Theme.canvas)
        .animation(isCalm ? nil : Theme.quick, value: showsList)
        .animation(isCalm ? nil : Theme.quick, value: isDrawn)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { room = $0 }
        .onChange(of: isWide ? showsList : app.isDrawerOpen, initial: true) { app.isListShown = $1 }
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
                } else if app.opening != nil {
                    Theme.canvas.ignoresSafeArea()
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
        // On a phone a panel is a sheet, which would cover the list.
        if isWide ? isCrowded : app.panel != .conversation { app.panel = nil }
        if isWide { app.showsProjects = true } else { app.isDrawerOpen = true }
    }

    // MARK: - Underneath

    private var isDrawn: Bool { !isWide && app.isDrawerOpen }
    /// Leaves enough of the open screen in sight to go back to it.
    private var drawer: CGFloat { min(room * 0.815, 360) }

    /// What is still seen of the open screen: pale, with round corners, and the way back.
    private var edge: some View {
        ZStack {
            Theme.canvas.opacity(0.6)
            // Drawn over the corners. Cutting them off would redraw the model through a mask, also while nothing moves.
            Corners().fill(Theme.canvas, style: FillStyle(eoFill: true))
            Corners().fill(Theme.side, style: FillStyle(eoFill: true))
            RoundedRectangle(cornerRadius: Corners.radius).strokeBorder(Theme.line)
        }
        .ignoresSafeArea()
        .contentShape(.rect)
        .onTapGesture { app.isDrawerOpen = false }
        .gesture(
            DragGesture(minimumDistance: 5, coordinateSpace: .global)
                .onChanged { pull = min(max($0.translation.width, -drawer), 0) }
                .onEnded { drag in
                    withAnimation(isCalm ? nil : Theme.quick) {
                        if drag.predictedEndTranslation.width < -drawer / 3 { app.isDrawerOpen = false }
                        pull = 0
                    }
                }
        )
        .accessibilityElement()
        .accessibilityLabel("Close the list")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { app.isDrawerOpen = false }
        .accessibilityAction(.escape) { app.isDrawerOpen = false }
    }
}

/// What lies outside a rounded screen.
private struct Corners: Shape {
    static let radius: CGFloat = 50

    nonisolated func path(in rect: CGRect) -> Path {
        var path = Path(rect)
        path.addRoundedRect(in: rect, cornerSize: CGSize(width: 50, height: 50), style: .continuous)
        return path
    }
}

/// Nothing open yet: the mark, a few things to ask for and the bar to ask in.
struct NewProject: View {
    @Environment(AppModel.self) private var app
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.gap) {
                // At its own size, where every pixel of the mark is two points. It is this screen's title.
                Image("Mark")
                    .accessibilityLabel("Rev0")
                    .accessibilityAddTraits(.isHeader)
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
        .background(Theme.canvas)
        .navigationTitle("")
        .toolbarTitleDisplayMode(.inline)
        // Only here: over a model the same drag turns it.
        .simultaneousGesture(
            DragGesture(minimumDistance: 30).onEnded { drag in
                guard width != .regular, drag.translation.width > 80, abs(drag.translation.height) < drag.translation.width / 2 else { return }
                app.isDrawerOpen = true
            }
        )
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
