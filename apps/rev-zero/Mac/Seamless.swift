import SwiftUI

extension View {
    /// One paper from the top edge of a window to the bottom, in light and in dark (D427). The system would draw a bar in a
    /// colour of its own over whatever does not scroll, such as the model, and a line under it.
    func seamless() -> some View {
        toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
            .containerBackground(Theme.canvas, for: .window)
            .background(Titlebar().accessibilityHidden(true))
    }

    /// For each column of a window, which takes this only from its own view: what scrolls beneath the head fades out, and is
    /// not cut off by a line.
    func fadesAtHead() -> some View {
        scrollEdgeEffectHidden(true, for: .top)
            .scrollEdgeEffectStyle(.soft, for: .bottom)
            .overlay(alignment: .top) {
                GeometryReader { page in
                    let head = page.safeAreaInsets.top
                    VStack(spacing: 0) {
                        Theme.canvas.frame(height: head)
                        PaperFade(to: .bottom).frame(height: PaperFade.height)
                    }
                    .offset(y: -head)
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
    }
}

// NATIVE: SwiftUI has no word for the line under a title bar, and each column of a split view brings its own.
private struct Titlebar: NSViewRepresentable {
    final class Finder: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            window?.titlebarSeparatorStyle = .none
            window?.titlebarAppearsTransparent = true
        }
    }

    func makeNSView(context: Context) -> Finder { Finder() }
    func updateNSView(_ view: Finder, context: Context) {}
}
