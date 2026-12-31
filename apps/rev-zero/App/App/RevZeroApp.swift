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
                .onOpenURL { app.links.open($0, in: app) }
                .task(id: app.account.isSignedIn) { await app.conversation.refresh() }
                .task(id: app.account.isSignedIn) { await app.syncAll() }
                .task(id: phase) { if phase == .active { await app.lookForNews() } }
                // A model on this device was chosen, and the voice of a conversation is Tau's.
                .onChange(of: app.models.isPrivate(app.content.pack, in: app.document?.about)) { if $1 { app.conversation.leave() } }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
                    app.releaseMemory()
                }
                // The system says so on a thread of its own.
                .onReceive(NotificationCenter.default.publisher(for: ProcessInfo.thermalStateDidChangeNotification).receive(on: RunLoop.main)) { _ in
                    app.measurements.noteHeat()
                }
                .onChange(of: phase) {
                    switch phase {
                    case .active:
                        app.away.returned()
                        app.notices.returned()
                        app.document?.bench.returned()
                        app.agent.team?.resolveUnused()
                        app.language.enterForeground()
                        app.measurements.resume()
                        Task { await app.credit.returned() }
                        Task {
                            await app.content.refresh()
                            await app.models.refresh()
                            await app.deviceModels.refresh()
                            if !app.conversation.isOn { await app.conversation.refresh() }
                        }
                    case .background:
                        app.away.left()
                        app.notices.left()
                        Task { await app.enterBackground() }
                    // The board stops before the app is out of sight, and also under the list of apps.
                    case .inactive: app.document?.bench.left()
                    default: break
                    }
                }
        }
        .commands { AppMenus(app: app) }
        // The system starts the app when a file of a model has arrived.
        .backgroundTask(.urlSession(ModelDownloads.identifier)) { [app] in await app.deviceModels.catchUp() }
    }
}
