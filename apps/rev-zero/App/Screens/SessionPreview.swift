import RevZeroCore
import SwiftUI

extension View {
    /// A long hold shows how the conversation of a session stands, with what can be done to it, so that nobody has to open one
    /// to find out whether it is the right one. Looking at it this way does not count as having seen it.
    func previews(_ session: TeamMember, of team: Team) -> some View {
        modifier(HoldsPreview(name: session.title) {
            SessionPreview(team: team, session: session)
        } actions: { app in
            Button("Open", systemImage: "text.bubble") { app.open(session) }
            if team.hasNews(session) { Button("Mark as seen", systemImage: "eye") { team.saw(session) } }
            SessionActions(team: team, session: session)
        })
    }

    /// The same for the project's own conversation. `open` is what a tap on the row does.
    func previewsConversation(of document: ModelDocument, open: @escaping () -> Void) -> some View {
        modifier(HoldsPreview(name: document.about.name) {
            ConversationPanel(document: document)
        } actions: { app in
            Button("Open", systemImage: "text.bubble", action: open)
            Button("Project settings", systemImage: "gearshape") { app.projectInSettings = document.about }
        })
    }
}

/// The system's own menu under a hold, with a conversation above it.
private struct HoldsPreview<Preview: View, Actions: View>: ViewModifier {
    let name: String
    @ViewBuilder let preview: () -> Preview
    @ViewBuilder let actions: (AppModel) -> Actions
    @Environment(AppModel.self) private var app
    @Environment(\.window) private var window

    func body(content: Content) -> some View {
        content
            .contentShape(Host.menuShape, .rect(cornerRadius: Theme.rowRadius))
            .contextMenu { // NATIVE
                actions(app).environment(app)
            } preview: {
                // The system shows it outside of the page, where nothing around the page reaches it.
                // An iPad gives it less room than it asks for, and would cut a fixed size at every edge.
                preview().environment(app)
                    .frame(minWidth: 0, idealWidth: size.width, maxWidth: size.width, minHeight: 0, idealHeight: size.height, maxHeight: size.height)
                    .background(Theme.canvas)
            }
            #if DEBUG && os(iOS)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { DemoHold.places[name] = $0 }
            #endif
    }

    /// Enough for the last messages, and room below for the menu.
    private var size: CGSize {
        CGSize(width: min(max(window.width - 32, 280), 380), height: min(max(window.height * 0.5, 180), 460))
    }
}

/// The end of a session's conversation, under its name and where it stands.
private struct SessionPreview: View {
    let team: Team
    let session: TeamMember

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .top, spacing: 8) {
                SessionSymbol(team: team, session: session)
                VStack(alignment: .leading, spacing: 1) {
                    Text(session.title).styled(.name)
                    Text(team.line(about: session)).styled(.detail)
                }
                .lineLimit(2)
                Spacer(minLength: 0)
            }
            .surface(.rows)
            .padding(.horizontal, Theme.pad).padding(.vertical, Theme.gap)
            Divider()
            SessionTalk(team: team, session: session)
        }
    }
}

/// What can be done to a session, wherever it is offered.
struct SessionActions: View {
    let team: Team
    let session: TeamMember
    @Environment(AppModel.self) private var app

    var body: some View {
        let state = team.state(of: session)
        Section {
            Button("Rename", systemImage: "pencil") { app.sessionToRename = session }
            if session.role == .thread {
                if state == .idle || state == .waitingOnYou {
                    Button("Mark as resolved", systemImage: "checkmark") { team.resolve(session.id) }
                } else if state == .resolved {
                    Button("Reopen", systemImage: "arrow.uturn.backward") { team.reopen(session) }
                }
            }
        }
        if team.isAtWork(session.id) {
            Button("Stop", systemImage: "stop", role: .destructive) { team.stop(session.id) }
        }
    }
}

/// Asks for the new name of a session. Not beside its row, which goes to another heading when its work ends, and would take
/// the question along.
struct RenamesSession: ViewModifier {
    @Environment(AppModel.self) private var app
    @State private var name = ""

    func body(content: Content) -> some View {
        content
            .alert(
                "Rename \(app.agent.team?.word.one ?? "session")",
                isPresented: Binding(get: { app.sessionToRename != nil }, set: { if !$0 { app.sessionToRename = nil } }), presenting: app.sessionToRename
            ) { session in
                TextField("Name", text: $name)
                Button("Cancel", role: .cancel) {}
                Button("Rename") {
                    // The assistant may have opened another project by now.
                    if let team = app.agent.team, team.members.contains(where: { $0 === session }) { team.rename(session, to: name) }
                }
            }
            .onChange(of: app.sessionToRename.map(ObjectIdentifier.init)) { if let session = app.sessionToRename { name = session.title } }
    }
}
