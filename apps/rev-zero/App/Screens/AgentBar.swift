import SwiftUI

/// The assistant, at the bottom of every screen: tap and talk, or type.
///
/// It is one view everywhere, so asking works the same on the project list, over the sliders and in the room.
struct AgentBar: View {
    var placeholder = "Ask for a change"
    @Environment(AppModel.self) private var app
    @State private var draft = ""
    @FocusState private var isTyping: Bool

    var body: some View {
        VStack(spacing: Theme.gap) {
            if let note { AgentNote(text: note.text, isProblem: note.isProblem) }
            Group {
                if app.dictation.phase != .idle { listening } else if app.agent.isWorking { working } else { composer }
            }
            .padding(6)
            .frame(minHeight: 56)
            // Tinted, so the words stay readable over a scrolling panel.
            .glassEffect(.regular.tint(Theme.card.opacity(0.8)).interactive(), in: .rect(cornerRadius: 28)) // NATIVE: Liquid Glass
        }
        .padding(.horizontal, Theme.pad)
        .padding(.bottom, 8)
        .frame(maxWidth: Theme.barWidth)
        .animation(Theme.quick, value: app.dictation.phase)
        .animation(Theme.quick, value: app.agent.isWorking)
        .sensoryFeedback(.start, trigger: app.dictation.phase) { $1 == .listening }
        .sensoryFeedback(.success, trigger: app.agent.isWorking) { $0 && !$1 && app.agent.problem == nil }
    }

    private var note: (text: String, isProblem: Bool)? {
        if let problem = app.dictation.problem ?? app.agent.problem { return (problem, true) }
        return app.agent.reply.isEmpty || app.panel == .conversation ? nil : (app.agent.reply, false)
    }

    private var composer: some View {
        HStack(alignment: .bottom, spacing: 4) {
            TextField(placeholder, text: $draft, axis: .vertical)
                .lineLimit(1...5)
                .focused($isTyping)
                .submitLabel(.send)
                .onSubmit(send)
                .padding(.leading, 14)
                .padding(.vertical, 11)
            if draft.isEmpty {
                circle("Talk", symbol: "mic.fill", action: listen)
            } else {
                circle("Send", symbol: "arrow.up", action: send)
            }
        }
    }

    private var listening: some View {
        HStack(spacing: Theme.gap) {
            Button("Cancel", systemImage: "xmark") { app.dictation.cancel() }
                .labelStyle(.iconOnly)
                .foregroundStyle(.secondary)
                .frame(width: Theme.target, height: Theme.target)
            Text(app.dictation.transcript.isEmpty ? (app.dictation.phase == .preparing ? "One moment" : "Listening") : app.dictation.transcript)
                .foregroundStyle(app.dictation.transcript.isEmpty ? .secondary : .primary)
                .lineLimit(4)
                .frame(maxWidth: .infinity, alignment: .leading)
            VoiceBars(level: app.dictation.level)
            circle("Send", symbol: "arrow.up") { app.dictation.finish() }
        }
    }

    private var working: some View {
        HStack(spacing: Theme.gap) {
            ProgressView().padding(.leading, 14)
            Text(app.agent.progress)
                .foregroundStyle(.secondary)
                .contentTransition(.opacity)
                .frame(maxWidth: .infinity, alignment: .leading)
            circle("Stop", symbol: "stop.fill") { app.agent.stop() }
        }
        .animation(Theme.quick, value: app.agent.progress)
        .accessibilityElement(children: .contain)
    }

    private func circle(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(Theme.onAccent)
                .frame(width: Theme.target, height: Theme.target)
                .background(Theme.accent, in: .circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }

    private func listen() {
        app.agent.dismiss()
        app.dictation.start { [app] in app.agent.send($0) }
    }

    private func send() {
        guard !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        app.agent.send(draft)
        draft = ""
        isTyping = false
    }
}

/// What the assistant just said, until it is dismissed.
private struct AgentNote: View {
    let text: String
    let isProblem: Bool
    @Environment(AppModel.self) private var app

    var body: some View {
        HStack(alignment: .top, spacing: Theme.gap) {
            VStack(alignment: .leading, spacing: Theme.gap) {
                Text(LocalizedStringKey(text))
                    .font(.callout)
                    .lineLimit(6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if app.agent.needsSignIn { SignInButton() }
            }
            if !app.agent.isWorking {
                Button("Dismiss", systemImage: "xmark") {
                    app.agent.dismiss()
                    app.dictation.problem = nil
                }
                .labelStyle(.iconOnly)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.secondary)
            }
        }
        .padding(Theme.pad)
        .background(Theme.card, in: .rect(cornerRadius: Theme.cardRadius))
        .overlay(alignment: .leading) {
            if isProblem { Capsule().fill(Theme.warning).frame(width: 3).padding(.vertical, 18).padding(.leading, 6) }
        }
        .shadow(color: .black.opacity(0.08), radius: 16, y: 6)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }
}

struct SignInButton: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.gap) {
            button
            // App Review asks for this before anything is sent, and by name (5.1.2).
            Text("When you ask the assistant, your words, your model and pictures of it go to Tau and to the AI service behind it, such as Anthropic or OpenAI.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }

    private var button: some View {
        Button {
            Task {
                do {
                    try await app.account.signIn()
                    app.agent.dismiss()
                } catch {
                    // Closing the sheet is a choice, not a fault.
                    if (error as NSError).domain != "com.apple.AuthenticationServices.WebAuthenticationSession" { app.problem = message(for: error) }
                }
            }
        } label: {
            Text("Sign in with Tau").fontWeight(.semibold).foregroundStyle(Theme.onAccent).frame(maxWidth: .infinity, minHeight: 32)
        }
        .buttonStyle(.borderedProminent) // NATIVE
        .buttonBorderShape(.capsule)
        .disabled(app.account.isSigningIn)
    }
}
