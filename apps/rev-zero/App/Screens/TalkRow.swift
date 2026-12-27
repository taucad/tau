import SwiftUI

/// The bar while the person and the assistant talk: what is being said, and what is being done about it.
struct TalkRow: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        HStack(spacing: 0) {
            Button { app.conversation.press() } label: { Chip(symbol: "xmark", isQuiet: true) }
                .buttonStyle(.plain)
                .accessibilityLabel("End the conversation")
            VStack(alignment: .leading, spacing: 2) {
                Text(words)
                    .font(.subheadline)
                    .foregroundStyle(app.conversation.caption.isEmpty ? .secondary : .primary)
                    .lineLimit(app.agent.isWorking ? 1 : 2)
                    .truncationMode(.head)
                if let activity = app.agent.activity, !app.isActivityInSight {
                    Text(activity.words)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .contentTransition(.opacity)
                        .transition(.opacity)
                }
            }
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
            VoiceBars(level: app.conversation.level)
                .padding(.trailing, app.agent.isWorking ? 0 : Theme.gap)
            if app.agent.isWorking {
                Button { app.agent.stop() } label: { Chip(symbol: "stop.fill", isMain: true) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Stop")
            }
        }
        .animation(Theme.quick, value: app.agent.activity)
        .animation(Theme.quick, value: app.isActivityInSight)
        .accessibilityElement(children: .contain)
    }

    private var words: String {
        if !app.conversation.isLive { return "One moment" }
        let caption = app.conversation.caption.trimmingCharacters(in: .whitespacesAndNewlines)
        if caption.isEmpty { return "Go ahead, I’m listening" }
        // The newest words matter, so a long sentence loses its beginning.
        let room = textSize.isAccessibilitySize ? 32 : 90
        return caption.count > room ? "… " + caption.suffix(room).drop { !$0.isWhitespace }.drop(while: \.isWhitespace) : caption
    }
}
