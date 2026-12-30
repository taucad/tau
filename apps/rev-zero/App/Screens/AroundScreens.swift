import SwiftUI

/// Over what was open, while the project that a link names is on its way.
struct ReadingLink: View {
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
struct SaysAnswers: ViewModifier {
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
