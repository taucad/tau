import RevZeroCore
import UIKit

/// The way of a picture out of its place to the whole screen, and back. The page below stays where it is and is seen again as
/// the picture leaves it (D1450).
// CUSTOM: the system's zoom moves the whole screen with its bars, and decides itself when a finger has closed it.
final class PictureFlight: NSObject, UIViewControllerTransitioningDelegate, UIViewControllerAnimatedTransitioning {
    private var isOpening = true
    /// Of the finger that let go, in points a second.
    var speed = CGVector.zero

    func animationController(forPresented presented: UIViewController, presenting: UIViewController, source: UIViewController) -> (any UIViewControllerAnimatedTransitioning)? {
        isOpening = true
        return self
    }

    func animationController(forDismissed dismissed: UIViewController) -> (any UIViewControllerAnimatedTransitioning)? {
        isOpening = false
        return self
    }

    static let length: TimeInterval = 0.42

    func transitionDuration(using context: (any UIViewControllerContextTransitioning)?) -> TimeInterval { Self.length }

    func animateTransition(using context: any UIViewControllerContextTransitioning) {
        guard let show = context.viewController(forKey: isOpening ? .to : .from) as? Slideshow else { return context.completeTransition(true) }
        if isOpening {
            show.view.frame = context.finalFrame(for: show)
            context.containerView.addSubview(show.view)
            show.view.layoutIfNeeded()
            show.arrive { context.completeTransition(true) }
        } else {
            show.leave(at: speed) { context.completeTransition(true) }
        }
    }

    /// A spring that does not swing. The middle takes up the speed of the finger, and the size does not.
    static func move(_ view: UIView? = nil, to middle: CGPoint = .zero, at speed: CGVector = .zero, with others: @escaping () -> Void, done: @escaping () -> Void) -> [UIViewPropertyAnimator] {
        let steady = UIViewPropertyAnimator(duration: length, timingParameters: UISpringTimingParameters(dampingRatio: 1))
        steady.addAnimations(others)
        var animators = [steady]
        if let view {
            // The system wants it as a share of the way that is left.
            func share(_ speed: CGFloat, of way: CGFloat) -> CGFloat { abs(way) < 1 ? 0 : min(20, max(-20, speed / way)) }
            let first = CGVector(dx: share(speed.dx, of: middle.x - view.center.x), dy: share(speed.dy, of: middle.y - view.center.y))
            let moving = UIViewPropertyAnimator(duration: length, timingParameters: UISpringTimingParameters(dampingRatio: 1, initialVelocity: first))
            moving.addAnimations { view.center = middle }
            animators.append(moving)
        }
        var left = animators.count
        for animator in animators {
            animator.addCompletion { _ in
                left -= 1
                if left == 0 { done() }
            }
            animator.startAnimation()
        }
        return animators
    }
}

/// A picture on its way: all of it as large as the screen has it, and cut to its small place at the other end.
final class FlyingPicture: UIView {
    private let picture = UIImageView()
    private let drawn = UIImageView()
    private let size: SlideSize

    init(_ image: UIImage, drawn marks: UIImage?) {
        size = SlideSize(width: image.size.width, height: image.size.height)
        super.init(frame: .zero)
        (clipsToBounds, isUserInteractionEnabled) = (true, false)
        layer.borderColor = UIColor(Theme.line).resolvedColor(with: .current).cgColor
        (picture.image, drawn.image) = (image, marks)
        for part in [picture, drawn] {
            part.contentMode = .scaleToFill
            addSubview(part)
        }
    }

    required init?(coder: NSCoder) { nil }

    /// As large as `room`, and not yet in its place. `isSmall` is as it looks in a conversation.
    func fill(_ room: CGSize, cornerRadius: CGFloat, line: CGFloat, showsTop: Bool, isSmall: Bool) {
        bounds.size = room
        layer.cornerRadius = cornerRadius
        layer.borderWidth = line
        let whole = slideFilling(picture: size, room: SlideSize(width: room.width, height: room.height))
        for part in [picture, drawn] {
            part.bounds.size = CGSize(width: whole.width, height: whole.height)
            part.center = CGPoint(x: room.width / 2, y: showsTop ? whole.height / 2 : room.height / 2)
        }
        // The small one is without, or has it once the message has.
        drawn.alpha = isSmall ? 0 : 1
    }
}
