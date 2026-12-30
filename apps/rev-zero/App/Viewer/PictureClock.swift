import QuartzCore

extension CAMetalDrawable {
    /// Say when this picture reached the screen, in the time of `CACurrentMediaTime`, or 0 if it never did. Call it
    /// before the picture is handed over.
    ///
    /// CI checks this file for a phone by itself, because the simulator does not have the system's answer.
    func whenShown(_ tell: @escaping @MainActor @Sendable (Double) -> Void) {
        #if targetEnvironment(simulator)
        // When it was drawn, which is near enough to try the counting.
        tell(CACurrentMediaTime())
        #else
        // The system answers on a thread of its own.
        addPresentedHandler { @Sendable shown in
            let time = shown.presentedTime
            Task { @MainActor in tell(time) }
        }
        #endif
    }
}

/// What became of one refresh of the screen.
enum RoomRefreshed: String {
    case shown = "shown"
    case full = "left out, two pictures were still being drawn"
    case lost = "left out, the phone's way was not known"
    case carried = "left out, the model went along with the phone"
    case same = "left out, nothing was new"
}

/// What `RoomScreen` counts.
enum RoomReport {
    case refreshed(RoomRefreshed)
    /// A picture reached the screen, on one that shows `rate` a second.
    case shown(at: Double, rate: Int)
    /// Work of the graphics processor on one picture, from its beginning to its end, with `side` percent of the screen's side.
    case drawn(milliseconds: Double, side: Int)
    /// The first part of that: the camera's picture.
    case filled(milliseconds: Double)
    case turned(milliseconds: Double)
    /// The main thread's part in one refresh. Nothing else on the screen moves meanwhile.
    case worked(milliseconds: Double)
    /// The same for another build or another choice of parts.
    case changed(milliseconds: Double)
    /// What RealityKit takes of one refresh before the graphics processor can begin.
    case handed(milliseconds: Double)
}
