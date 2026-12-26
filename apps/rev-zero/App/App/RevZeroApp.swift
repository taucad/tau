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
                        app.measurements.resume()
                        Task {
                            await app.content.refresh()
                            await app.models.refresh()
                        }
                    case .background: Task { await app.enterBackground() }
                    default: break
                    }
                }
        }
    }
}
