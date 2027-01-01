import PencilKit
import RevZeroCore
import UIKit

/// One picture as large as the screen. Two fingers or a double tap make it larger, and with the pencil on a finger draws.
// NATIVE: UIScrollView zooms, PKCanvasView draws.
final class SlideshowPage: UIViewController, UIScrollViewDelegate, PKCanvasViewDelegate {
    let place: Int
    var onZoom: (Bool) -> Void = { _ in }
    var onTap: () -> Void = {}
    /// The person drew something, or took it back.
    var onDraw: (PictureMarks?) -> Void = { _ in }

    private let file: URL
    private var marks: PictureMarks?
    /// It moves with a finger that may put the picture back (`Slideshow`).
    let scroll = UIScrollView()
    private let picture = UIImageView()
    let canvas = PKCanvasView()
    /// Its size is that of the picture at rest, and what was drawn is measured in it.
    let sheet = UIView()
    private let tap = UITapGestureRecognizer()
    private let doubleTap = UITapGestureRecognizer()
    private var isDrawing = false

    /// The one that was tapped comes with its picture already read, because that flies to its place.
    init(_ file: URL, place: Int, marks: PictureMarks?, picture image: UIImage? = nil) {
        (self.file, self.place, self.marks) = (file, place, marks)
        super.init(nibName: nil, bundle: nil)
        picture.image = image
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        (scroll.delegate, scroll.maximumZoomScale, scroll.contentInsetAdjustmentBehavior) = (self, 5, .never)
        (scroll.showsVerticalScrollIndicator, scroll.showsHorizontalScrollIndicator) = (false, false)
        scroll.frame = view.bounds
        scroll.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(scroll)
        scroll.addSubview(sheet)
        for part in [picture, canvas] {
            part.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            sheet.addSubview(part)
        }
        (canvas.isOpaque, canvas.backgroundColor, canvas.drawingPolicy, canvas.delegate) = (false, .clear, .anyInput, self)
        (canvas.isScrollEnabled, canvas.isUserInteractionEnabled) = (false, false)
        // Ink is the colour that was picked, also on a dark screen: what lies under it does not turn dark.
        canvas.overrideUserInterfaceStyle = .light
        (sheet.isAccessibilityElement, sheet.accessibilityTraits, sheet.accessibilityLabel) = (true, .image, "Picture \(place + 1)")
        doubleTap.numberOfTapsRequired = 2
        doubleTap.addTarget(self, action: #selector(zoom))
        tap.addTarget(self, action: #selector(tapped))
        tap.require(toFail: doubleTap)
        for recognizer in [tap, doubleTap] { view.addGestureRecognizer(recognizer) }
        guard picture.image == nil else { return }
        let file = file
        Task { [weak self] in
            let image = await Self.read(file)
            guard let self else { return }
            picture.image = image
            lay()
        }
    }

    /// Ready to be drawn, so that the first swipe does not wait for it.
    @concurrent nonisolated static func read(_ file: URL) async -> UIImage? { await UIImage(contentsOfFile: file.path)?.byPreparingForDisplay() }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        lay()
    }

    /// Missing while it is being read.
    var image: UIImage? { picture.image }

    /// What was drawn on it, as large as it stands.
    var drawn: UIImage? {
        guard !canvas.drawing.strokes.isEmpty, sheet.bounds.width > 0 else { return nil }
        var drawn: UIImage?
        UITraitCollection(userInterfaceStyle: .light).performAsCurrent { drawn = canvas.drawing.image(from: sheet.bounds, scale: 2) }
        return drawn
    }

    /// Where the picture is at rest.
    private var rest: CGRect { rest(in: view.bounds) }

    func rest(in room: CGRect) -> CGRect {
        guard let size = picture.image?.size, size.width > 0, size.height > 0 else { return room }
        let scale = min(room.width / size.width, room.height / size.height)
        let fitted = CGSize(width: size.width * scale, height: size.height * scale)
        return CGRect(x: room.midX - fitted.width / 2, y: room.midY - fitted.height / 2, width: fitted.width, height: fitted.height)
    }

    private func lay() {
        let size = rest.size
        guard picture.image != nil, size.width > 0, sheet.bounds.size != size else { return middle() }
        scroll.zoomScale = 1
        sheet.frame = CGRect(origin: .zero, size: size)
        scroll.contentSize = size
        // The device was turned, or the page came back.
        if let marks { canvas.drawing = marks.drawing(on: size) }
        middle()
    }

    /// Smaller than the screen it stands in the middle. While somebody draws, all of it can be pulled out from under the
    /// buttons and the pens.
    private func middle() {
        let (room, size) = (view.bounds.size, sheet.frame.size)
        let (side, over) = (max(0, (room.width - size.width) / 2), max(0, (room.height - size.height) / 2))
        let least = isDrawing ? (top: view.safeAreaInsets.top + 60, bottom: view.safeAreaInsets.bottom + 120) : (top: 0, bottom: 0)
        scroll.contentInset = UIEdgeInsets(top: max(over, least.top), left: side, bottom: max(over, least.bottom), right: side)
    }

    /// `isOn` is whether a finger draws. Two still move the picture then.
    func draw(_ isOn: Bool) {
        isDrawing = isOn
        canvas.isUserInteractionEnabled = isOn
        (tap.isEnabled, doubleTap.isEnabled) = (!isOn, !isOn)
        scroll.panGestureRecognizer.minimumNumberOfTouches = isOn ? 2 : 1
        middle()
    }

    /// The next time it is as large as the screen again.
    func settle() { scroll.zoomScale = 1 }

    @objc private func tapped() { onTap() }

    @objc private func zoom() {
        let animated = !UIAccessibility.isReduceMotionEnabled
        guard scroll.zoomScale <= 1 else { return scroll.setZoomScale(1, animated: animated) }
        let (point, side) = (doubleTap.location(in: sheet), CGSize(width: scroll.bounds.width / 2.5, height: scroll.bounds.height / 2.5))
        scroll.zoom(to: CGRect(x: point.x - side.width / 2, y: point.y - side.height / 2, width: side.width, height: side.height), animated: animated)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { scrollView === scroll ? sheet : nil }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        guard scrollView === scroll else { return }
        middle()
        onZoom(scroll.zoomScale > 1.01)
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        // Not when the sheet itself put it there.
        guard isDrawing, sheet.bounds.width > 0 else { return }
        marks = canvas.drawing.strokes.isEmpty ? nil : PictureMarks(drawing: canvas.drawing, size: sheet.bounds.size)
        onDraw(marks)
    }
}

/// What was drawn on a picture, and how large the picture was meanwhile.
nonisolated struct PictureMarks: Sendable {
    let drawing: PKDrawing
    let size: CGSize

    func drawing(on other: CGSize) -> PKDrawing {
        drawing.transformed(using: CGAffineTransform(scaleX: other.width / size.width, y: other.height / size.height))
    }

    /// The picture with it. A small one is made larger, because lines have to stay sharp on it.
    @concurrent func picture(of file: URL) async -> Data? {
        guard let image = UIImage(contentsOfFile: file.path), size.width > 0 else { return nil }
        let pixels = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        let larger = max(1, 1_024 / max(pixels.width, pixels.height, 1))
        let whole = CGRect(x: 0, y: 0, width: (pixels.width * larger).rounded(), height: (pixels.height * larger).rounded())
        let format = UIGraphicsImageRendererFormat()
        (format.scale, format.opaque) = (1, true)
        return UIGraphicsImageRenderer(size: whole.size, format: format).jpegData(withCompressionQuality: 0.9) { _ in
            image.draw(in: whole)
            UITraitCollection(userInterfaceStyle: .light).performAsCurrent {
                drawing.image(from: CGRect(origin: .zero, size: size), scale: whole.width / size.width).draw(in: whole)
            }
        }
    }
}
