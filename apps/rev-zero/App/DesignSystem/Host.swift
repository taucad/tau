import SwiftUI
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// What the app asks of the system it runs on, where a phone and a Mac have different words for it. Everything else calls
/// this, so no screen has to know which of the two it is on.
enum Host {
    /// What a person takes hold of a part with.
    static var hand: String {
        #if os(iOS)
        "a finger"
        #else
        "the pointer"
        #endif
    }

    /// What a menu lifts from the page when it opens. A Mac opens it beside the pointer and lifts nothing.
    static var menuShape: ContentShapeKinds {
        #if os(iOS)
        .contextMenuPreview
        #else
        .interaction
        #endif
    }

    /// The app may use the graphics processor and is seen.
    static var isActive: Bool {
        #if os(iOS)
        UIApplication.shared.applicationState == .active
        #else
        true
        #endif
    }

    /// iOS ends an app that uses the graphics processor from here. A Mac lets it go on.
    static var isInBackground: Bool {
        #if os(iOS)
        UIApplication.shared.applicationState == .background
        #else
        false
        #endif
    }

    /// The person asked for less motion.
    static var isCalm: Bool {
        #if os(iOS)
        UIAccessibility.isReduceMotionEnabled
        #else
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        #endif
    }

    /// Settings and the like have a window of their own, and a card at a button may reach out of the window.
    static var hasWindows: Bool {
        #if os(iOS)
        false
        #else
        true
        #endif
    }

    /// A pointer is what the person has, always and not by chance.
    static var hasPointer: Bool {
        #if os(iOS)
        ProcessInfo.processInfo.isiOSAppOnMac
        #else
        true
        #endif
    }

    /// Whether a picture travels from its place in a list to the viewer. A Mac opens things where they open.
    static var picturesTravel: Bool {
        #if os(iOS)
        !isCalm
        #else
        false
        #endif
    }

    /// Whatever is being written in, anywhere in the app, is no longer.
    static func endTyping() {
        #if os(iOS)
        _ = UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        #else
        NSApp.keyWindow?.makeFirstResponder(nil)
        #endif
    }

    /// The screen stays on while somebody talks or a trial runs, though nobody touches anything.
    static var isKeptAwake = false {
        didSet {
            guard isKeptAwake != oldValue else { return }
            #if os(iOS)
            UIApplication.shared.isIdleTimerDisabled = isKeptAwake
            #else
            if let waking { ProcessInfo.processInfo.endActivity(waking) }
            waking = isKeptAwake ? ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleDisplaySleepDisabled], reason: "Listening") : nil
            #endif
        }
    }
    #if os(macOS)
    private static var waking: (any NSObjectProtocol)?
    #endif

    /// Undoes or redoes in the words that are being written. False when none are.
    static func stepsInWords(isRedo: Bool) -> Bool {
        #if os(iOS)
        writer = nil
        UIApplication.shared.sendAction(#selector(UIResponder.isAsked), to: nil, from: nil, for: nil)
        guard let writer, writer is any UITextInput else { return false }
        if isRedo { writer.undoManager?.redo() } else { writer.undoManager?.undo() }
        return true
        #else
        guard NSApp.keyWindow?.firstResponder is NSTextView else { return false }
        return NSApp.sendAction(Selector(isRedo ? "redo:" : "undo:"), to: nil, from: nil)
        #endif
    }
    #if os(iOS)
    fileprivate static weak var writer: UIResponder?
    #endif

    /// Where the system lets a person choose how notifications are shown.
    static var notificationSettings: String {
        #if os(iOS)
        UIApplication.openNotificationSettingsURLString
        #else
        "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
        #endif
    }

    static func copy(_ words: String) {
        #if os(iOS)
        UIPasteboard.general.string = words
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(words, forType: .string)
        #endif
    }

    /// Asks for the time to write things down while the app is being left.
    static func finishing(_ work: () async -> Void) async {
        #if os(iOS)
        let task = UIApplication.shared.beginBackgroundTask()
        await work()
        UIApplication.shared.endBackgroundTask(task)
        #else
        await work()
        #endif
    }

    /// The name and version of the system, for a report.
    static var system: String {
        #if os(iOS)
        "\(UIDevice.current.systemName) \(UIDevice.current.systemVersion)"
        #else
        "macOS \(ProcessInfo.processInfo.operatingSystemVersionString)"
        #endif
    }

    /// Says something to somebody who hears the app. Nobody else is told.
    static func say(_ words: String) { AccessibilityNotification.Announcement(words).post() }

    /// What is felt under the finger.
    enum Touch { case held, limit, set }
    static func feel(_ touch: Touch) {
        #if os(iOS)
        switch touch {
        case .held: medium.impactOccurred()
        case .limit: rigid.impactOccurred()
        case .set: light.impactOccurred()
        }
        #else
        if touch == .limit { NSHapticFeedbackManager.defaultPerformer.perform(.levelChange, performanceTime: .default) }
        #endif
    }

    /// Wakes the motor, which takes a moment, so that what is felt next is felt on time.
    static func readyToFeel() {
        #if os(iOS)
        medium.prepare()
        rigid.prepare()
        #endif
    }
    #if os(iOS)
    // Kept, because a new one has to wake the motor first.
    private static let medium = UIImpactFeedbackGenerator(style: .medium)
    private static let rigid = UIImpactFeedbackGenerator(style: .rigid)
    private static let light = UIImpactFeedbackGenerator(style: .light)
    #endif
}

extension View {
    /// A finished file can be pulled from here into the Finder, a mail or another app.
    func dragsOut(_ file: URL) -> some View { onDrag { NSItemProvider(contentsOf: file) ?? NSItemProvider() } } // NATIVE
}

extension Color {
    /// A colour by its parts, each from 0 to 1.
    nonisolated struct Ink: Sendable {
        let red, green, blue, alpha: CGFloat

        init(red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat = 1) { (self.red, self.green, self.blue, self.alpha) = (red, green, blue, alpha) }
        init(white: CGFloat, alpha: CGFloat = 1) { self.init(red: white, green: white, blue: white, alpha: alpha) }
        /// From `0xRRGGBB`.
        init(shade: UInt32) { self.init(red: CGFloat(shade >> 16 & 0xFF) / 255, green: CGFloat(shade >> 8 & 0xFF) / 255, blue: CGFloat(shade & 0xFF) / 255) }
    }

    /// One that depends on light and dark, and on whether the person asked for more contrast.
    ///
    /// SwiftUI asks for the colour on its drawing thread, where a closure of the main actor stops the app.
    nonisolated static func varying(_ pick: @escaping @Sendable (_ isDark: Bool, _ hasMoreContrast: Bool) -> Ink) -> Color {
        #if os(iOS)
        Color(uiColor: UIColor { @Sendable traits in
            let ink = pick(traits.userInterfaceStyle == .dark, traits.accessibilityContrast == .high)
            return UIColor(red: ink.red, green: ink.green, blue: ink.blue, alpha: ink.alpha)
        })
        #else
        Color(nsColor: NSColor(name: nil) { @Sendable appearance in
            let name = appearance.bestMatch(from: [.aqua, .darkAqua, .accessibilityHighContrastAqua, .accessibilityHighContrastDarkAqua])
            let ink = pick(name == .darkAqua || name == .accessibilityHighContrastDarkAqua, name == .accessibilityHighContrastAqua || name == .accessibilityHighContrastDarkAqua)
            return NSColor(srgbRed: ink.red, green: ink.green, blue: ink.blue, alpha: ink.alpha)
        })
        #endif
    }
}

#if os(iOS)
private extension UIResponder {
    /// The system sends this to whoever has the keyboard.
    @objc func isAsked() { Host.writer = self }
}
#endif
