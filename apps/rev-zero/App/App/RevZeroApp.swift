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
                        app.language.enterForeground()
                        app.measurements.resume()
                        Task {
                            await app.content.refresh()
                            await app.models.refresh()
                            await app.deviceModels.refresh()
                        }
                    case .background: Task { await app.enterBackground() }
                    default: break
                    }
                }
        }
        // The system starts the app when a file of a model has arrived.
        .backgroundTask(.urlSession(ModelDownloads.identifier)) { [app] in await app.deviceModels.catchUp() }
    }
}
