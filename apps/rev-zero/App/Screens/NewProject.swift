import SwiftUI

/// The start of something new, and all there is before the first project: the name, a few things to ask for and the bar
/// to ask in.
struct NewProject: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.isLow) private var isLow

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.gap) {
                // At its own size, where every pixel of it is two points, or at half of it. It is this screen's title.
                Wordmark(height: isLow ? Wordmark.large / 2 : Wordmark.large)
                    .padding(.bottom, Theme.gap)
                Text("Describe a thing. Get a model you can turn, resize and print.")
                    .styled(.title)
                    .padding(.bottom, Theme.gap)
                starters
            }
            .padding(Theme.pad)
            .frame(maxWidth: 560)
            // One column in the middle of a wide screen.
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.canvas)
        .navigationTitle("")
        .toolbarTitleDisplayMode(.inline)
        .safeAreaBar(edge: .bottom) { AgentBar(placeholder: textSize.isAccessibilitySize ? "Describe it" : "What do you want to make?").overPaper() }
    }

    private var starters: some View {
        ForEach(app.content.pack.starters) { starter in
            Button { app.agent.send(starter.prompt) } label: {
                Label(starter.title, systemImage: starter.symbol)
                    .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                    .padding(Theme.pad)
                    .background(Theme.card, in: .rect(cornerRadius: Theme.cardRadius))
            }
            .buttonStyle(.plain)
            .disabled(app.agent.isWorking)
        }
    }
}
