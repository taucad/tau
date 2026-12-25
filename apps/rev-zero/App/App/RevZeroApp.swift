import SwiftUI

@main
struct RevZeroApp: App {
    @State private var app = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            HomeScreen()
                .environment(app)
                .tint(Theme.accent)
                .preferredColorScheme(app.appearance.scheme)
                .task { await app.start() }
                .task(id: app.account.isSignedIn) { await app.conversation.refresh() }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
                    app.releaseMemory()
                }
                .onChange(of: phase) {
                    switch phase {
                    case .active:
                        Task {
                            await app.content.refresh()
                            await app.models.refresh()
                            if !app.conversation.isOn { await app.conversation.refresh() }
                        }
                    case .background: Task { await app.enterBackground() }
                    default: break
                    }
                }
        }
    }
}
