import SwiftUI

/// How bright the light on the model in the room is, for as long as the right measure is looked for. It stands over the
/// model that it changes, and only while Debugging is on.
struct RoomBrightness: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        @Bindable var app = app
        HStack(spacing: Theme.gap) {
            Slider(value: $app.roomBrightness, in: -2...2, step: 0.1) { // NATIVE
                Text("Brightness of the model")
            } minimumValueLabel: {
                Image(systemName: "sun.min").mark(beside: .action).accessibilityHidden(true)
            } maximumValueLabel: {
                Image(systemName: "sun.max").mark(beside: .action).accessibilityHidden(true)
            }
            .accessibilityValue(value)
            Button { app.roomBrightness = 0 } label: {
                Text(value).monospacedDigit().styled(.action)
                    .frame(minWidth: Theme.target, minHeight: Theme.target)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Reset the brightness")
        }
        .surface(.bar)
        .padding(.horizontal, Theme.pad)
        .glassEffect(.regular, in: .capsule) // NATIVE: Liquid Glass
        .frame(maxWidth: Theme.panelWidth)
        .padding(.horizontal, Theme.pad)
        .padding(.top, Theme.gap)
    }

    /// In powers of two, as a camera counts.
    private var value: String { app.roomBrightness.formatted(.number.precision(.fractionLength(1)).sign(strategy: .always(includingZero: false))) }
}
