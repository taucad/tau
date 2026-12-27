import SwiftUI

/// Something the person sent while the assistant works, at the end of the conversation until it goes in. A long hold sends
/// it now, or takes it back to be changed.
///
/// A dotted outline and no fill, because it is not read yet. It is filled like the others once it goes in.
struct WaitingMessage: View {
    let message: FollowUp
    @Environment(AppModel.self) private var app

    /// As wide as the words are here, so that they do not break differently on the card.
    @State private var width: CGFloat = 0

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            words
                .foregroundStyle(.secondary)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
                .padding(.horizontal, 14).padding(.vertical, 10)
                // CUSTOM: the system has no message bubble.
                .overlay {
                    RoundedRectangle(cornerRadius: 20)
                        .strokeBorder(Color.secondary, style: StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [3, 5]))
                }
                .contentShape(.rect(cornerRadius: 20))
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
                } preview: {
                    words.frame(idealWidth: width, maxWidth: width, alignment: .leading)
                        .padding(.horizontal, 14).padding(.vertical, 10)
                        .background(Theme.personBubble)
                }
            if !message.pictures.isEmpty {
                Label(message.pictures.count == 1 ? "1 picture" : "\(message.pictures.count) pictures", systemImage: "photo")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 48)
    }

    private var words: some View { Text(message.words) }
}
