import AppKit
import SwiftUI

// What the shared screens call by the name that iOS has for it, where a Mac has the same thing under another one, or needs
// nothing at all in its place. Nothing here decides or draws anything.

typealias UIImage = NSImage
typealias UIColor = NSColor

nonisolated extension NSImage {
    convenience init(cgImage: CGImage) { self.init(cgImage: cgImage, size: .zero) }

    private var bitmap: NSBitmapImageRep? { cgImage(forProposedRect: nil, context: nil, hints: nil).map(NSBitmapImageRep.init(cgImage:)) }
    func pngData() -> Data? { bitmap?.representation(using: .png, properties: [:]) }
    func jpegData(compressionQuality quality: Double) -> Data? { bitmap?.representation(using: .jpeg, properties: [.compressionFactor: quality]) }

    /// Read now, and not when it is first drawn.
    @concurrent func byPreparingForDisplay() async -> NSImage? { cgImage(forProposedRect: nil, context: nil, hints: nil).map { NSImage(cgImage: $0) } }

    @concurrent func byPreparingThumbnail(ofSize size: CGSize) async -> NSImage? {
        guard let whole = cgImage(forProposedRect: nil, context: nil, hints: nil),
              let page = CGContext(
                  data: nil, width: max(Int(size.width), 1), height: max(Int(size.height), 1), bitsPerComponent: 8, bytesPerRow: 0,
                  space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              )
        else { return nil }
        page.interpolationQuality = .high
        page.draw(whole, in: CGRect(x: 0, y: 0, width: page.width, height: page.height))
        return page.makeImage().map { NSImage(cgImage: $0) }
    }
}

extension Image {
    init(uiImage: NSImage) { self.init(nsImage: uiImage) }
}

/// A Mac's window has one kind of title.
enum BarTitle { case automatic, inline, large }
/// A Mac has one keyboard.
enum Keys { case numbersAndPunctuation }

extension View {
    func navigationBarTitleDisplayMode(_ title: BarTitle) -> some View { self }
    func keyboardType(_ keys: Keys) -> some View { self }
    /// A plain list has no space between its sections here.
    func listSectionSpacing(_ spacing: CGFloat) -> some View { self }
    /// A Mac says what a button is in a tooltip, where a phone shows it large under a finger that rests.
    func accessibilityShowsLargeContentViewer(@ViewBuilder _ large: () -> some View) -> some View { self }
}

extension ToolbarItemPlacement {
    static var topBarLeading: ToolbarItemPlacement { .navigation }
    static var topBarTrailing: ToolbarItemPlacement { .primaryAction }
}

/// A Mac's camera is for faces and not for things on a table. Pictures come from Photos and from files.
enum CameraPicker { static let isAvailable = false }

/// A Mac cannot lay a model over what its camera sees.
enum RoomCamera { static let isSupported = false }
