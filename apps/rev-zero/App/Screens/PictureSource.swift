import SwiftUI

extension View {
    /// Goes on a small picture that opens as large as the screen: it grows out of here, and shrinks back when it is closed.
    /// `name` is that of its file, or of what was attached. `showsTop` is for one that is cut off below and not all round.
    @ViewBuilder func opens(_ name: String?, as picture: UIImage?, cornerRadius: CGFloat, showsTop: Bool = false) -> some View {
        #if os(iOS)
        modifier(OpensPicture(name: picture == nil ? nil : name, cornerRadius: cornerRadius, showsTop: showsTop))
        #else
        self
        #endif
    }
}

#if os(iOS)
/// There is one of each picture: while it is out, its place is empty.
@Observable final class PicturesOut {
    static let shared = PicturesOut()
    /// The one that is as large as the screen, or on its way.
    var name: String?
}

private struct OpensPicture: ViewModifier {
    let name: String?
    let cornerRadius: CGFloat
    let showsTop: Bool

    func body(content: Content) -> some View {
        content
            .opacity(name != nil && PicturesOut.shared.name == name ? 0 : 1)
            .background { if let name { PictureSource(name: name, cornerRadius: cornerRadius, showsTop: showsTop) } }
    }
}

/// Where a small picture is. It draws nothing.
// NATIVE: UIView. A picture flies over every other view, and SwiftUI does not say where a view is for that.
struct PictureSource: UIViewRepresentable {
    let name: String
    let cornerRadius: CGFloat
    let showsTop: Bool

    final class Place: UIView {
        var name: String?
        var cornerRadius: CGFloat = 0
        var showsTop = false
    }

    func makeUIView(context: Context) -> Place {
        let view = Place()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: Place, context: Context) {
        (view.name, view.cornerRadius, view.showsTop) = (name, cornerRadius, showsTop)
    }

    /// Where a picture is in sight on a screen. The last one lies over the others.
    static func place(of name: String, in screen: UIView) -> Place? {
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
