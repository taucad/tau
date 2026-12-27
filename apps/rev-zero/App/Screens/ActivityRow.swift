import SwiftUI

/// The last line of the conversation while the assistant works: what it is doing now, and for how long it has worked.
struct ActivityRow: View {
    let activity: Activity
    @Environment(AppModel.self) private var app

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            ProgressView().controlSize(.small)
            Text(activity.words)
                .contentTransition(.opacity)
                .fixedSize(horizontal: false, vertical: true)
            // Its own clock: the system draws the seconds, and nothing here runs for them.
            Text(activity.start, style: .timer)
                .monospacedDigit()
                .foregroundStyle(.tertiary)
            Spacer(minLength: 0)
        }
        .font(.callout)
        .foregroundStyle(.secondary)
        .animation(Theme.quick, value: activity.words)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(activity.words)
        .accessibilityAddTraits(.updatesFrequently)
        // Scrolled away, it leaves the words to the bar.
        .onScrollVisibilityChange(threshold: 0.5) { app.isActivityInSight = $0 }
        .onDisappear { app.isActivityInSight = false }
    }
}
