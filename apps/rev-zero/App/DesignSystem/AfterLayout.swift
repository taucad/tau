import SwiftUI

/// What a layout tells, and the screen shows. A part that is in sight changes the bar, which needs another layout. In the
/// middle of an animation the system lays that one out at another moment of the animation, the part is out of sight there,
/// and the bar changes back. When each change is made at once that never ends, and the app stands still. So what is learned
/// from a layout is said here and changes the screen after it. Every layout then comes to its end and is drawn
/// (`specs/layout`).
enum AfterLayout {
    /// In the order in which it is told, so what was seen last holds.
    static func tell(_ change: @escaping @MainActor () -> Void) {
        DispatchQueue.main.async { change() }
    }
}
