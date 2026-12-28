import SwiftUI

/// Something the person sent while the assistant works, at the end of the conversation until it goes in. A long hold sends
/// it now, or takes it back to be changed.
///
/// Pale words in an outline, because it is not said yet.
struct WaitingMessage: View {
    let message: FollowUp
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            Text(message.words)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 14).padding(.vertical, 10)
                // A long hold lifts this, and without anything behind them the words would be lost.
                .background(Theme.canvas, in: .rect(cornerRadius: 20))
                .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(Theme.line) }
                .contentShape([.interaction, .contextMenuPreview], .rect(cornerRadius: 20))
                .accessibilityValue("Waiting to be read")
                .contextMenu { // NATIVE
                    if app.agent.canHurry(message) {
                        Button("Send now", systemImage: "arrow.up") { app.agent.hurry(message.id) }
                    }
                    // The project's agents have it already, and it cannot be taken from them.
                    if !message.isHanded {
                        Button("Edit", systemImage: "pencil") { app.agent.takeBack(message.id) }
                    }
                    Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.words }
                }
            if !message.pictures.isEmpty {
                Label(message.pictures.count == 1 ? "1 picture" : "\(message.pictures.count) pictures", systemImage: "photo")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 48)
    }
}
