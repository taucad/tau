import SwiftUI

/// What was asked and what changed. Words only; the model shows the rest.
///
/// It lies over the whole model, which stays in sight and keeps changing behind the words.
struct ConversationPanel: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityReduceTransparency) private var isOpaque

    var body: some View {
        ScrollViewReader { list in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Theme.gap) {
                    ForEach(document.project.chat) { entry in
                        VStack(spacing: 6) {
                            if entry.role == .assistant { Answer(entry: entry) } else { bubble(entry.role, entry.text) }
                            if entry.id == newestAnswer { ReportButton(answer: entry.text) }
                            if let count = entry.pictures {
                                Label(count == 1 ? "1 picture" : "\(count) pictures", systemImage: "photo")
                                    .font(.caption).foregroundStyle(.secondary)
                                    .frame(maxWidth: .infinity, alignment: .trailing)
                            }
                        }
                    }
                    if app.agent.isWorking, !app.agent.reply.isEmpty { bubble(.assistant, app.agent.reply) }
                }
                .padding(Theme.pad)
                // A line of words stays short enough to read on an iPad.
                .frame(maxWidth: Theme.barWidth)
                .frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            // CUSTOM: a veil of the canvas, not glass, which would blur the model away. It leaves the words a contrast of at
            // least 4.5 to 1 over a black part in light and over a white one in dark.
            .background { Theme.canvas.opacity(isOpaque ? 0.96 : 0.6).ignoresSafeArea() }
            .task(id: app.messageToShow) {
                // A long message is read from its start.
                guard let message = app.messageToShow else { return }
                list.scrollTo(message, anchor: .top)
                app.messageToShow = nil
            }
            .overlay {
                if document.project.chat.isEmpty {
                    ContentUnavailableView("No conversation yet", systemImage: "text.bubble", description: Text("Tap the microphone and say what to change."))
                }
            }
        }
    }

    /// Only one answer carries the button, so the words stay the quietest thing here.
    private var newestAnswer: ChatEntry.ID? { document.project.chat.last { $0.role == .assistant }?.id }

    @ViewBuilder private func bubble(_ role: ChatEntry.Role, _ text: String) -> some View {
        switch role {
        case .person:
            Text(text)
                .padding(.horizontal, 14).padding(.vertical, 10)
                .background(Theme.accent.opacity(0.14), in: .rect(cornerRadius: 20))
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.leading, 48)
        case .assistant:
            Text(LocalizedStringKey(text)).frame(maxWidth: .infinity, alignment: .leading)
        case .problem:
            Label(text, systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(Theme.warning)
        }
    }
}

/// A finished answer. A long hold on it says what wrote it, and copies it.
private struct Answer: View {
    let entry: ChatEntry
    @Environment(AppModel.self) private var app

    /// As wide as the words are here, so that they do not break differently on the card.
    @State private var width: CGFloat = 0

    var body: some View {
        words
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .contentShape(.rect)
            .contextMenu { // NATIVE
                Section(author) {
                    Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = entry.text }
                }
            } preview: {
                // The words have nothing behind them here, and would be lifted without a card. The system makes the card
                // narrower when it is too tall for the screen, so the width is no more than a wish.
                words.frame(idealWidth: width, maxWidth: width).padding(Theme.gap).background(Theme.card)
            }
    }

    private var words: some View {
        Text(LocalizedStringKey(entry.text)).frame(maxWidth: .infinity, alignment: .leading)
    }

    private var author: String {
        switch entry.author {
        case nil: "Model not recorded"
        case ChatEntry.app: "Answered by Rev0 itself"
        case ChatEntry.voice: "Spoken by \(Sending.voiceRecipient)’s voice model"
        case let model?: "Answered by \(app.models.name(of: model))"
        }
    }
}

/// Tells Tau about an answer that is wrong or offensive, in a mail the person reads and sends. App Review asks for a way
/// to do this (1.2).
private struct ReportButton: View {
    let answer: String
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button("Report this answer", systemImage: "flag") {
            guard let mail = AboutPage.mail(subject: "Report an answer in Rev0", body: "What is wrong with it?\n\n\n\nThe answer:\n\(answer.prefix(4000))") else { return }
            openURL(mail) { isOpened in
                if !isOpened { app.problem = "No mail app is set up here. Write to \(AboutPage.address)." }
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, minHeight: Theme.target, alignment: .leading)
        .contentShape(.rect)
        .buttonStyle(.plain)
    }
}
