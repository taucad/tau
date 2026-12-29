import SwiftUI

/// How bright the light on the model in the room is, for as long as the right measure is looked for. The menu at the top
/// opens it while Debugging is on, and it stands over the model that it changes.
struct RoomBrightness: View {
    let close: () -> Void
    @Environment(AppModel.self) private var app

    var body: some View {
        @Bindable var app = app
        HStack(spacing: 8) {
            Button(action: close) {
                Image(systemName: "xmark").styled(.action, .back).frame(width: Theme.target, height: Theme.target).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close brightness")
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
        .padding(.horizontal, 4)
        .glassEffect(.regular, in: .capsule) // NATIVE: Liquid Glass
        .frame(maxWidth: Theme.panelWidth)
        .padding(.horizontal, Theme.pad)
        .padding(.top, Theme.gap)
    }

    /// In powers of two, as a camera counts.
    private var value: String { app.roomBrightness.formatted(.number.precision(.fractionLength(1)).sign(strategy: .always(includingZero: false))) }
}
