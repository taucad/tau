import RevZeroCore
import SwiftUI

/// The last line of the conversation while the assistant works: what it is doing now, and for how long it has worked.
struct ActivityRow: View {
    let activity: Activity
    /// As a sign it is the wheel and the time. VoiceOver still hears what is done.
    var form = LineForm.words
    @Environment(AppModel.self) private var app

    var body: some View {
        Marked {
            ProgressView().controlSize(.small)
        } words: {
            if form == .words {
                Text(activity.words)
                    .contentTransition(.opacity)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // Its own clock: the system draws the seconds, and nothing here runs for them.
            Text(activity.start, style: .timer)
                .monospacedDigit()
        }
        .styled(.words, .back)
        .surface(.talk)
        .animation(Theme.quick, value: activity.words)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(activity.words)
        .accessibilityAddTraits(.updatesFrequently)
        // Scrolled away, it leaves the words to the bar.
        .onScrollVisibilityChange(threshold: 0.5) { app.isActivityInSight = $0 }
        .onDisappear { app.isActivityInSight = false }
    }
}

/// The last line of the conversation when the app was closed while the assistant worked. It stands where the work would.
struct StandstillRow: View {
    /// As a sign it is the mark alone. VoiceOver still hears what happened.
    let form: LineForm
    @Environment(AppModel.self) private var app
    /// The words begin where those of `Marked` do. In the middle here, because the button is higher than a line.
    @ScaledMetric(relativeTo: .callout) private var side = Theme.talk.mark

    var body: some View {
        HStack(spacing: Theme.talk.markWords) {
            Image(systemName: "pause.fill")
                .mark(beside: .words)
                .frame(width: side, height: side)
                .accessibilityLabel(app.agent.problem ?? "Paused")
            if form == .words { Text("Paused").styled(.words, .back).accessibilityHidden(true) }
            Button("Go on") { app.agent.goOn() }
                .styled(.action)
                .buttonStyle(.bordered) // NATIVE
                .buttonBorderShape(.capsule)
                .frame(minHeight: Theme.target)
            Spacer(minLength: 0)
        }
        .surface(.talk)
    }
}
