import SwiftUI

/// Something the person sent while the assistant works, at the end of the conversation until it goes in.
///
/// Pale words in an outline, because it is not said yet.
struct WaitingMessage: View {
    let message: FollowUp
    @Environment(AppModel.self) private var app

    var body: some View {
        VStack(alignment: .trailing, spacing: 2) {
            Text(message.words)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 14).padding(.vertical, 10)
                .overlay { RoundedRectangle(cornerRadius: 20).strokeBorder(Theme.line) }
            HStack(spacing: 8) {
                if !message.pictures.isEmpty {
                    Label("\(message.pictures.count)", systemImage: "photo")
                        .accessibilityLabel(message.pictures.count == 1 ? "1 picture" : "\(message.pictures.count) pictures")
                }
                Text("Goes in at the next step")
                // The project's agents have it already, and it cannot be taken from them.
                if !message.isHanded {
                    Button { app.agent.takeBack(message.id) } label: {
                        Text("Edit").fontWeight(.medium).foregroundStyle(Color.primary)
                            .frame(minWidth: Theme.target, minHeight: Theme.target)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("Takes the message back, so that you can change it")
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 48)
        .accessibilityElement(children: .contain)
    }
}
