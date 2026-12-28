import SwiftUI

/// Something the person sent while the assistant works, at the end of the conversation until it goes in. A long hold sends
/// it now, or takes it back to be changed.
///
/// Pale words in an outline, because it is not said yet.
struct WaitingMessage: View {
    let message: FollowUp
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(alignment: .trailing, spacing: Theme.talk.within) {
            if !message.pictures.isEmpty {
                Label(message.pictures.count == 1 ? "1 picture" : "\(message.pictures.count) pictures", systemImage: "photo")
                    .font(.footnote).foregroundStyle(.secondary)
                    .padding(.trailing, Theme.talk.bubbleSide)
            }
            Text(message.words)
                .foregroundStyle(.secondary)
                // A long hold lifts this, and without anything behind them the words would be lost.
                .filled(Theme.canvas)
                .overlay { RoundedRectangle(cornerRadius: Theme.talk.bubbleRadius).strokeBorder(Theme.line) }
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
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, Theme.talk.personFree)
    }
}
