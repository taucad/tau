import SwiftUI

/// Every project as a picture, and one place to ask for the next. The app opens here.
struct ProjectsPage: View {
    /// The list stands beside it and carries the name already.
    let isBesideList: Bool
    @Environment(AppModel.self) private var app

    var body: some View {
        PiecePage {
            ForEach(projects) { PieceTile(.project($0)) }
        }
        .navigationTitle(isBesideList ? "Projects" : "")
        .toolbar {
            if !isBesideList {
                ToolbarItem(placement: .principal) { Wordmark() }
            }
        }
    }

    /// Pinned ones first, as in the list. The store lists them by their last change.
    private var projects: [Project] { app.projects.filter(\.isPinned) + app.projects.filter { !$0.isPinned } }
}
