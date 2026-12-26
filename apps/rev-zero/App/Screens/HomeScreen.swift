import SwiftUI

/// Every project as a picture, and one place to ask for the next.
struct HomeScreen: View {
    @Environment(AppModel.self) private var app
    @State private var doomed: Project?
    /// The project whose screen last finished sliding in.
    @State private var shown: UUID?
    /// Counts the reports that closed nothing.
    @State private var ignored = 0
    @Environment(\.dynamicTypeSize) private var textSize

    private let columns = [GridItem(.adaptive(minimum: 156, maximum: 280), spacing: Theme.gap)]

    var body: some View {
        @Bindable var app = app
        // Read here, so that `leave` can make the stack look again.
        let _ = ignored
        NavigationStack {
            ScrollView {
                if isWelcome { welcome } else { grid }
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.canvas)
            // On the welcome the mark is the name, so the bar does not say it a second time. The title is small on
            // both, because a bar that goes from small to large after the first project stays small until pulled.
            .navigationTitle(isWelcome ? "" : "Rev0")
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Examples", systemImage: "books.vertical") { app.showsExamples = true }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Settings", systemImage: "person.crop.circle") { app.showsSettings = true }
                }
            }
            .safeAreaBar(edge: .bottom) { AgentBar(placeholder: textSize.isAccessibilitySize ? "Describe it" : "What do you want to make?") }
            .navigationDestination(isPresented: Binding(get: { app.document != nil }, set: { if !$0 { leave() } })) {
                if let document = app.document {
                    ProjectScreen(document: document)
                        .id(document.id)
                        .background { BackButtonOnly { shown = document.id } }
                }
            }
        }
        .sheet(isPresented: $app.showsSettings) { SettingsScreen() }
        .sheet(isPresented: $app.showsExamples) { ExamplesScreen() }
        .alert("Something went wrong", isPresented: Binding(get: { app.problem != nil }, set: { if !$0 { app.problem = nil } })) {
        } message: {
            Text(app.problem ?? "")
        }
        .confirmationDialog(
            "Delete “\(doomed?.name ?? "")”?", isPresented: Binding(get: { doomed != nil }, set: { if !$0 { doomed = nil } }),
            titleVisibility: .visible, presenting: doomed
        ) { project in
            Button("Delete project", role: .destructive) { Task { await app.delete(project) } }
        } message: { _ in
            Text("It exists only on this device, so this cannot be undone.")
        }
    }

    /// The person went back. The stack also says so when a screen has finished sliding away, and on a slow device the
    /// next project can be open and on its way in by then. That one stays.
    private func leave() {
        guard app.document?.id == shown else {
            ignored += 1
            return
        }
        Task { await app.close() }
    }

    /// Nothing made yet: the mark and a few things to ask for.
    private var isWelcome: Bool { app.isLoaded && app.projects.isEmpty }

    private var welcome: some View {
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

    private var grid: some View {
        LazyVGrid(columns: columns, spacing: Theme.gap) {
            ForEach(app.projects) { project in
                Button {
                    Task { do { try await app.open(project) } catch { app.problem = message(for: error) } }
                } label: {
                    ProjectTile(project: project, picture: app.store.thumbnail(of: project.id), version: app.pictures[project.id, default: 0])
                }
                .buttonStyle(.plain)
                .contextMenu {
                    Button("Delete", systemImage: "trash", role: .destructive) { doomed = project }
                }
            }
        }
        .padding(Theme.pad)
    }
}

private struct ProjectTile: View {
    let project: Project
    let picture: URL
    /// Rises when the picture is written, which is after the list is already back on screen.
    let version: Int
    @State private var image: UIImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            RoundedRectangle(cornerRadius: Theme.cardRadius)
                .fill(Theme.card)
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let image {
                        Image(uiImage: image).resizable().scaledToFill()
                    } else {
                        Image(systemName: "cube").font(.largeTitle).foregroundStyle(.tertiary)
                    }
                }
                .clipShape(.rect(cornerRadius: Theme.cardRadius))
            VStack(alignment: .leading, spacing: 2) {
                Text(project.name).font(.subheadline.weight(.medium)).lineLimit(1)
                Text(project.updatedAt, format: .relative(presentation: .named)).font(.caption).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 6)
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
        // Decoded at tile size: a grid of full pictures is how a project list runs out of memory.
        .task(id: version) {
            image = await UIImage(contentsOfFile: picture.path(percentEncoded: false))?.byPreparingThumbnail(ofSize: CGSize(width: 512, height: 512))
        }
    }
}

/// Leaves the back button as the only way out of a screen. Fingers on a model turn and zoom it, so none of them may
/// close it: the system's swipes back are off, and the zoom transition is not used because a pinch would undo it.
// CUSTOM: SwiftUI cannot turn the swipes off and keep the button.
private struct BackButtonOnly: UIViewControllerRepresentable {
    /// The screen is in place, and the one before it is gone.
    let onArrival: () -> Void

    func makeUIViewController(context: Context) -> Holder {
        let holder = Holder()
        holder.onArrival = onArrival
        return holder
    }

    func updateUIViewController(_ holder: Holder, context: Context) { holder.onArrival = onArrival }

    final class Holder: UIViewController {
        var onArrival: () -> Void = {}

        override func viewIsAppearing(_ animated: Bool) {
            super.viewIsAppearing(animated)
            stopSwipes()
        }

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            stopSwipes()
            onArrival()
        }

        private func stopSwipes() {
            navigationController?.interactivePopGestureRecognizer?.isEnabled = false
            navigationController?.interactiveContentPopGestureRecognizer?.isEnabled = false
        }
    }
}
