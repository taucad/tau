import SwiftUI

/// Something the person sent while the assistant works, at the end of the conversation until it goes in. A long hold sends
/// it now, or takes it back to be changed.
///
/// Pale words in an outline, because it is not said yet.
struct WaitingMessage: View {
    let message: FollowUp
    @Environment(AppModel.self) private var app

    /// As wide as the words are here, so that they do not break differently on the card.
    @State private var width: CGFloat = 0

    var body: some View {
        VStack(alignment: .trailing, spacing: Theme.talk.within) {
            if !message.pictures.isEmpty {
                Label(message.pictures.count == 1 ? "1 picture" : "\(message.pictures.count) pictures", systemImage: "photo")
                    .font(.footnote).foregroundStyle(.secondary)
                    .padding(.trailing, Theme.talk.bubbleSide)
            }
            words
                .foregroundStyle(.secondary)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
                .padding(.horizontal, Theme.talk.bubbleSide).padding(.vertical, Theme.talk.bubbleTop)
                .overlay { RoundedRectangle(cornerRadius: Theme.talk.bubbleRadius).strokeBorder(Theme.line) }
                .contentShape(.rect(cornerRadius: Theme.talk.bubbleRadius))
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
                        .padding(.horizontal, Theme.talk.bubbleSide).padding(.vertical, Theme.talk.bubbleTop)
                        .background(Theme.personBubble)
                }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, Theme.talk.personFree)
    }

    private var words: some View { Text(message.words) }
}
