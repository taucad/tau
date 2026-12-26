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
