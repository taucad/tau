import SwiftUI

/// Every project as a picture, and one place to ask for the next. The app opens here.
struct ProjectsPage: View {
    /// The list stands beside it and carries the name already.
    let isBesideList: Bool
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var doomed: Project?

    private let columns = [GridItem(.adaptive(minimum: 156, maximum: 280), spacing: Theme.gap, alignment: .top)]

    var body: some View {
        ScrollView {
            LazyVGrid(columns: columns, spacing: Theme.gap) {
                ForEach(projects) { project in
                    Button { Task { await app.visit(project) } } label: {
                        ProjectTile(project: project)
                    }
                    .buttonStyle(.plain)
                    .projectMenu(project, doomed: $doomed)
                }
            }
            .padding(Theme.pad)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.canvas)
        .navigationTitle(isBesideList ? "Projects" : "")
        .toolbarTitleDisplayMode(.inline)
        .toolbar {
            if !isBesideList {
                ToolbarItem(placement: .principal) { Wordmark() }
            }
        }
        .safeAreaBar(edge: .bottom) { AgentBar(placeholder: textSize.isAccessibilitySize ? "Describe it" : "What do you want to make?") }
        .deletesProject($doomed)
    }

    /// Pinned ones first, as in the list. The store lists them by their last change.
    private var projects: [Project] { app.projects.filter(\.isPinned) + app.projects.filter { !$0.isPinned } }
}

private struct ProjectTile: View {
    let project: Project

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            RoundedRectangle(cornerRadius: Theme.cardRadius)
                .fill(Theme.card)
                .aspectRatio(1, contentMode: .fit)
                .overlay { StillPicture(project: project.id) }
                .clipShape(.rect(cornerRadius: Theme.cardRadius))
            ProjectCaption(project: project).padding(.horizontal, 6)
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}
