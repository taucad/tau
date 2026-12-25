import SwiftUI

/// The projects, and one place to ask for the next. A phone shows one or the other. On a wide screen the projects stand
/// beside whatever is open.
struct HomeScreen: View {
    @Environment(AppModel.self) private var app
    /// The project whose screen last came up.
    @State private var shown: UUID?
    @State private var room: CGFloat = 0
    @Environment(\.horizontalSizeClass) private var width

    var body: some View {
        @Bindable var app = app
        Group {
            if width == .regular { wide } else { narrow }
        }
        .onChange(of: width == .regular && showsList, initial: true) { app.isListBeside = $1 }
        .sheet(isPresented: $app.showsSettings) { SettingsScreen() }
        .sheet(isPresented: $app.showsExamples) { ExamplesScreen() }
        .alert("Something went wrong", isPresented: Binding(get: { app.problem != nil }, set: { if !$0 { app.problem = nil } })) {
        } message: {
            Text(app.problem ?? "")
        }
    }

    // MARK: - Wide

    // CUSTOM: the system's split view lies glass over the model, and its swipes would take the drags that turn it.
    private var wide: some View {
        HStack(spacing: 0) {
            if showsList {
                ProjectList(isBeside: true)
                    .frame(width: Theme.sideWidth)
                    .background(Theme.side)
                    .transition(.move(edge: .leading))
                Divider().ignoresSafeArea()
            }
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
                    if !showsList {
                        ToolbarItem(placement: .topBarLeading) { Button("Show projects", systemImage: "sidebar.left", action: showList) }
                    }
                }
            }
        }
        .background(Theme.canvas)
        .animation(Theme.quick, value: showsList)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { room = $0 }
    }

    /// A panel, the model and the projects need the width of an iPad on its side.
    private var isCrowded: Bool {
        room < 1060 && app.document != nil && (app.panel == .parameters || app.panel == .parts)
    }
    private var showsList: Bool { app.showsProjects && !isCrowded }

    private func showList() {
        if isCrowded { app.panel = nil }
        app.showsProjects = true
    }

    // MARK: - Narrow

    private var narrow: some View {
        // Read here, so that `leave` can make the stack look again.
        let _ = shown
        return NavigationStack {
            Group {
                if app.isLoaded, app.projects.isEmpty {
                    NewProject(actions: [settings])
                } else {
                    ProjectList(isBeside: false)
                        .navigationTitle("Rev0")
                        .safeAreaBar(edge: .bottom) { NewProjectBar(actions: [settings]) }
                }
            }
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Examples", systemImage: "books.vertical") { app.showsExamples = true }
                }
            }
            .navigationDestination(isPresented: Binding(get: { app.document != nil }, set: { if !$0 { leave() } })) {
                if let document = app.document {
                    ProjectScreen(document: document)
                        .id(document.id)
                        .background { BackButtonOnly() }
                        .onAppear { shown = document.id }
                }
            }
        }
    }

    private var settings: AgentBar.Action {
        AgentBar.Action(title: "Account and settings", symbol: "person") { app.showsSettings = true }
    }

    /// The person went back. The stack also says so when a screen has finished sliding away, and on a slow device the
    /// next project can be open by then. That one stays.
    private func leave() {
        guard app.document?.id == shown else {
            shown = nil
            return
        }
        Task { await app.leave() }
    }
}

/// Nothing open yet: the mark, a few things to ask for and the bar to ask in.
struct NewProject: View {
    var actions: [AgentBar.Action] = []
    @Environment(AppModel.self) private var app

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
        .safeAreaBar(edge: .bottom) { NewProjectBar(actions: actions) }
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

struct NewProjectBar: View {
    let actions: [AgentBar.Action]
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        AgentBar(placeholder: textSize.isAccessibilitySize ? "Describe it" : "What do you want to make?", actions: actions)
    }
}

/// Leaves the back button as the only way out of a screen. Fingers on a model turn and zoom it, so none of them may
/// close it: the system's swipes back are off, and the zoom transition is not used because a pinch would undo it.
// CUSTOM: SwiftUI cannot turn the swipes off and keep the button.
private struct BackButtonOnly: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> Holder { Holder() }
    func updateUIViewController(_ holder: Holder, context: Context) {}

    final class Holder: UIViewController {
        override func viewIsAppearing(_ animated: Bool) {
            super.viewIsAppearing(animated)
            stopSwipes()
        }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            stopSwipes()
        }

        private func stopSwipes() {
            navigationController?.interactivePopGestureRecognizer?.isEnabled = false
            navigationController?.interactiveContentPopGestureRecognizer?.isEnabled = false
        }
    }
}
