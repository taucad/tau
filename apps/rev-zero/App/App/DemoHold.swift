#if DEBUG
import RevZeroCore
import UIKit

/// A long hold on a row that shows a conversation. The simulator has no finger, so the system is asked for the menu by the
/// name it has inside UIKit. No build that people get has this file.
enum DemoHold {
    /// Where each row with such a menu is on the screen, by its name.
    static var places: [String: CGRect] = [:]

    static func run(on name: String) async throws {
        // A busy machine is still placing the rows when the page is there, so it looks again for up to ten seconds.
        var under = "nothing"
        for turn in 0..<40 {
            if let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first,
               // With large text a row can reach below the screen.
               let place = places[name]?.intersection(window.bounds), !place.isEmpty {
                let point = CGPoint(x: place.midX, y: place.midY)
                var view = window.hitTest(point, with: nil)
                under = "\(view.map { String(describing: type(of: $0)) } ?? "no view") at \(point)"
                while let here = view {
                    for case let interaction as UIContextMenuInteraction in here.interactions where present(interaction, at: here.convert(point, from: window)) {
                        return try await waitForMenu(of: name, in: window)
                    }
                    view = here.superview
                }
            }
            // A list makes only the rows near the screen, and with large text not even the first may be one.
            if turn >= 8 { scroll(to: places[name]) }
            try await Task.sleep(for: .milliseconds(250))
        }
        print("demo failed: \(name) has no menu, but \(under)") // lint: allow read by CI
    }

    /// Moves the list in the middle of the screen on by a little, and not beyond its end, until the row is on the screen.
    private static func scroll(to place: CGRect?) {
        guard let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first,
              place?.intersects(window.bounds) != true else { return }
        var view = window.hitTest(CGPoint(x: window.bounds.midX, y: window.bounds.midY), with: nil)
        while let here = view, !(here is UIScrollView) { view = here.superview }
        guard let list = view as? UIScrollView else { return }
        let end = max(list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height, list.contentOffset.y)
        list.contentOffset.y = min(list.contentOffset.y + 120, end)
    }

    /// Gives the keyboard to the one field on the screen.
    static func write() async throws {
        for _ in 0..<40 {
            let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
            if let field = window.flatMap(field), field.becomeFirstResponder() {
                try await Task.sleep(for: .seconds(2))
                return print("composer: the field has the keyboard: \(field.isFirstResponder)") // lint: allow read by CI
            }
            try await Task.sleep(for: .milliseconds(250))
        }
        print("demo failed: there is no field to write in") // lint: allow read by CI
    }

    /// Presses in the card that is written in, and then outside it. There is no finger, so this begins where the system has
    /// told of a tap.
    static func leave() async throws {
        guard let window = windows.first(where: \.isKeyWindow), let field = field(in: window),
              let watch = views(in: window).lazy.compactMap({ $0 as? PressWatch.Watch }).first(where: \.isOn)
        else { return print("demo failed: nothing listens for a press outside the composer") } // lint: allow read by CI
        let card = watch.convert(watch.bounds, to: window)
        for (name, point) in [("inside", CGPoint(x: card.midX, y: card.midY)), ("outside", CGPoint(x: card.midX, y: card.minY - 40))] {
            watch.press(at: point, on: window.hitTest(point, with: nil))
            try await Task.sleep(for: .seconds(2))
            print("composer: pressed \(name), the field has the keyboard: \(field.isFirstResponder)") // lint: allow read by CI
        }
    }

    private static func field(in view: UIView) -> UIView? {
        if view is UITextInput, view.canBecomeFirstResponder { return view }
        return view.subviews.lazy.compactMap(field).first
    }

    private static func waitForMenu(of name: String, in window: UIWindow) async throws {
        var isShown = false
        for _ in 0..<40 where !isShown {
            try await Task.sleep(for: .milliseconds(250))
            isShown = shows(window) || window.windowScene?.windows.contains(where: shows) == true
        }
        // It grows out of the row.
        try await Task.sleep(for: .seconds(2))
        print("hold: \(name), menu shown: \(isShown)") // lint: allow read by CI
        if !isShown { print("demo failed: no menu for \(name)") } // lint: allow read by CI
    }

    private static func present(_ interaction: UIContextMenuInteraction, at point: CGPoint) -> Bool {
        let selector = NSSelectorFromString("_presentMenuAtLocation:")
        guard let method = class_getInstanceMethod(UIContextMenuInteraction.self, selector) else { return false }
        typealias Present = @convention(c) (AnyObject, Selector, CGPoint) -> Void
        unsafeBitCast(method_getImplementation(method), to: Present.self)(interaction, selector, point)
        return true
    }

    /// The title of a project opens its menu and closes it again, slowly enough to be seen. The system cuts a picture of the
    /// button for that (D579), so this says how much of it is kept and that no glass is in it, and photographs the way back.
    static func closeTitleMenu() async throws {
        guard let window = windows.first(where: \.isKeyWindow), let button = buttons(in: window).first(where: { isInBar($0) && $0.bounds.width > 60 }) else {
            return print("demo failed: the title has no menu") // lint: allow read by CI
        }
        let place = button.convert(button.bounds, to: window)
        let glass = views(in: window).filter(isGlass).map { $0.convert($0.bounds, to: window) }.first { $0.contains(CGPoint(x: place.midX, y: place.midY)) }
        print("title menu: \(Int(place.height)) points are kept, enough: \(place.height >= CGFloat(barKept())), glass under it is \(Int(glass?.height ?? 0)) high, in it: \(views(in: button).contains(where: isGlass))") // lint: allow read by CI
        button.performPrimaryAction()
        try await Task.sleep(for: .seconds(2))
        var pictures = [picture(of: window)]
        print("title menu: open: \(windows.contains(where: shows))") // lint: allow read by CI
        for window in windows { window.layer.speed = 0.1 }
        button.contextMenuInteraction?.dismissMenu()
        for _ in 0..<20 {
            try await Task.sleep(for: .milliseconds(80))
            pictures.append(picture(of: window))
        }
        for window in windows { window.layer.speed = 1 }
        try await Task.sleep(for: .seconds(1))
        print("title menu: closed: \(!windows.contains(where: shows))") // lint: allow read by CI
        for (number, picture) in pictures.enumerated() {
            try picture.jpegData(compressionQuality: 0.8)?.write(to: .documentsDirectory.appending(path: "title-menu-\(String(format: "%02d", number)).jpg"))
        }
    }

    /// Buttons on this screen that open a menu and have glass in what the system lifts for it. There is no way to write one, so
    /// this only finds what the system changes.
    static var faults: [String] {
        windows.flatMap(buttons).filter { views(in: $0).contains(where: isGlass) }.map { "glass in the button of a menu at \($0.convert($0.bounds, to: nil))" }
    }

    private static var windows: [UIWindow] { UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows) }
    private static func views(in view: UIView) -> [UIView] { [view] + view.subviews.flatMap(views) }
    private static func buttons(in view: UIView) -> [UIControl] {
        views(in: view).compactMap { $0 as? UIControl }.filter { $0.isContextMenuInteractionEnabled && $0.contextMenuInteraction != nil && $0.window != nil }
    }
    private static func isGlass(_ view: UIView) -> Bool { String(describing: type(of: view)).contains("GlassInteraction") }
    private static func isInBar(_ view: UIView) -> Bool { sequence(first: view, next: \.superview).contains { $0 is UINavigationBar } }

    private static func picture(of window: UIWindow) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 2
        return UIGraphicsImageRenderer(size: CGSize(width: window.bounds.width, height: 420), format: format).image { _ in
            for each in windows { each.drawHierarchy(in: each.bounds, afterScreenUpdates: false) }
        }
    }

    private static func shows(_ view: UIView) -> Bool {
        String(describing: type(of: view)).contains("ContextMenuContainer") || view.subviews.contains(where: shows)
    }
}
#endif
