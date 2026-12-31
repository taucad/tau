import RevZeroCore
import SwiftUI

/// The last line of the conversation while the assistant works: what it is doing now, and for how long.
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
        .onScrollVisibilityChange(threshold: 0.5) {
            Loops.note("activity in sight", "\($0)")
            tell(isInSight: $0)
        }
        .onDisappear { tell(isInSight: false) }
    }

    private func tell(isInSight: Bool) {
        AfterLayout.tell { [app] in if app.isActivityInSight != isInSight { app.isActivityInSight = isInSight } }
    }
}
