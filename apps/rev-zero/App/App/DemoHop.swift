#if DEBUG
import UIKit

/// A way to a session, from wherever the person is: it slides once, and the way back leads through every place where they were,
/// the last first.
enum DemoHop {
    static func run(in app: AppModel, jump: () -> Void) async {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        guard let root = scene?.keyWindow?.rootViewController, let stack = find(in: root) else {
            return print("demo failed: no stack") // lint: allow read by CI
        }
        // What was opened before may still be on its way in, and would count as a slide of this one.
        await settle(stack, in: app)
        var (depths, slides, isSliding) = ([stack.viewControllers.count], 0, false)
        jump()
        for _ in 0..<250 {
            try? await Task.sleep(for: .milliseconds(8))
            if depths.last != stack.viewControllers.count { depths.append(stack.viewControllers.count) }
            let slidesNow = stack.transitionCoordinator != nil
            if slidesNow, !isSliding { slides += 1 }
            isSliding = slidesNow
        }
        var back: [String] = []
        await settle(stack, in: app)
        for _ in app.sessionScreens {
            // As the button at the top left does it.
            stack.popViewController(animated: true)
            await settle(stack, in: app)
            back.append(app.session?.title ?? (app.isAtSessions ? "all" : "the project"))
        }
        print("hop: screens \(depths.map(String.init).joined(separator: ", ")), slides \(slides), back to \(back.joined(separator: ", "))") // lint: allow read by CI
    }

    /// Until the stack has the screens that the app says, and none of them moves. A busy machine can take seconds for one slide.
    private static func settle(_ stack: UINavigationController, in app: AppModel) async {
        for _ in 0..<400 {
            if stack.transitionCoordinator == nil, stack.viewControllers.count == app.sessionScreens.count + 1 { return }
            try? await Task.sleep(for: .milliseconds(50))
        }
        print("demo failed: the screens did not come to rest") // lint: allow read by CI
    }

    private static func find(in controller: UIViewController) -> UINavigationController? {
        if let stack = controller as? UINavigationController { return stack }
        for child in controller.children { if let stack = find(in: child) { return stack } }
        return nil
    }
}
#endif
