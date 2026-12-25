import SwiftUI

/// What was asked and what changed. Words only; the model shows the rest.
struct ConversationPanel: View {
    let document: ModelDocument
    @Environment(AppModel.self) private var app

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: Theme.gap) {
                ForEach(document.project.chat) { entry in
                    bubble(entry.role, entry.text)
                    if let count = entry.pictures {
                        Label(count == 1 ? "1 picture" : "\(count) pictures", systemImage: "photo")
                            .font(.caption).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .trailing)
                    }
                }
                if app.agent.isWorking, !app.agent.reply.isEmpty { bubble(.assistant, app.agent.reply) }
            }
            .padding(Theme.pad)
        }
        .defaultScrollAnchor(.bottom)
        .overlay {
            if document.project.chat.isEmpty {
                ContentUnavailableView("No conversation yet", systemImage: "text.bubble", description: Text("Tap the microphone and say what to change."))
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
