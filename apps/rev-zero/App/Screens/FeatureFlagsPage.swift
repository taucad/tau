import SwiftUI

/// What the person can try or turn on for themselves.
struct FeatureFlagsPage: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        Form { // NATIVE
            ForEach(FeatureFlag.allCases) { flag in
                Section {
                    Toggle(flag.title, isOn: Binding(get: { app.flags.contains(flag) }, set: { app.turn(flag, on: $0) }))
                        .tint(Theme.switchOn)
                } footer: {
                    Text(flag.detail).footnote()
                }
            }
        }
    }
}
