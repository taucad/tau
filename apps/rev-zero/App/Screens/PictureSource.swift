import SwiftUI

extension View {
    /// Goes on a small picture that opens as large as the screen: it grows out of here, and shrinks back when it is closed.
    /// `name` is that of its file, or of what was attached.
    @ViewBuilder func opens(_ name: String?, as picture: UIImage?, cornerRadius: CGFloat) -> some View {
        #if os(iOS)
        background { if let name, let picture { PictureSource(name: name, picture: picture, cornerRadius: cornerRadius) } }
        #else
        self
        #endif
    }
}

#if os(iOS)
/// The same picture once more, behind the one that is seen.
// NATIVE: UIImageView. The system's zoom asks for a view, and SwiftUI has none to give.
struct PictureSource: UIViewRepresentable {
    let name: String
    let picture: UIImage
    let cornerRadius: CGFloat

    final class Place: UIImageView { var name: String? }

    func makeUIView(context: Context) -> Place {
        let view = Place()
        (view.contentMode, view.clipsToBounds) = (.scaleAspectFill, true)
        return view
    }

    func updateUIView(_ view: Place, context: Context) {
        (view.name, view.image, view.layer.cornerRadius) = (name, picture, cornerRadius)
    }

    /// The view fills its room, and does not ask for as much as the picture has.
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Place, context: Context) -> CGSize? { proposal.replacingUnspecifiedDimensions() }

    /// Where a picture is in sight on a screen. The last one lies over the others.
    static func place(of name: String, in screen: UIView) -> UIView? {
        for view in screen.subviews.reversed() {
            if let found = place(of: name, in: view) { return found }
        }
        guard let place = screen as? Place, place.name == name, isInSight(place) else { return nil }
        return place
    }

    /// Not when it is scrolled out of its row.
    private static func isInSight(_ place: UIView) -> Bool {
        var (view, seen) = (place, place.bounds)
        while let next = view.superview {
            seen = view.convert(seen, to: next)
            if next.clipsToBounds || next.superview == nil { seen = seen.intersection(next.bounds) }
            guard !seen.isEmpty, !next.isHidden else { return false }
            view = next
        }
        return true
    }
}
#endif
