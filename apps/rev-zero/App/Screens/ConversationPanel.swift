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
                            bubble(entry.role, entry.text)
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

    @ViewBuilder private func bubble(_ role: ChatEntry.Role, _ text: String) -> some View {
        switch role {
        case .person:
            Text(text)
                .padding(.horizontal, 14).padding(.vertical, 10)
                .background(Theme.accent.opacity(0.14), in: .rect(cornerRadius: 20))
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.leading, 48)
        case .assistant:
            Text(LocalizedStringKey(text)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
        case .problem:
            Label(text, systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(Theme.warning)
        }
    }
}
