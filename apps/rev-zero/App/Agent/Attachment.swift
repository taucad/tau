import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// A picture that goes to the assistant with a request. It is written afresh, so where and when it was taken stay behind.
nonisolated struct Attachment: Identifiable, Hashable, Sendable {
    /// How many go with one request.
    static let limit = 16

    let id = UUID()
    /// As it is sent. No more than a model looks at, so a photo of 48 megapixels is never held.
    let data: Data
    /// For the composer.
    let preview: Data

    /// From the camera, which gives a picture and no file.
    @concurrent static func make(from photo: UIImage) async -> Attachment? {
        guard let data = photo.jpegData(compressionQuality: 0.9) else { return nil }
        return await make(from: data)
    }

    @concurrent static func make(from data: Data) async -> Attachment? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let picture = jpeg(source, side: 1_280), let preview = jpeg(source, side: 256)
        else { return nil }
        return Attachment(data: picture, preview: preview)
    }

    private static func jpeg(_ source: CGImageSource, side: Int) -> Data? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: side,
        ]
        let data = NSMutableData()
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let file = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(file, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        return CGImageDestinationFinalize(file) ? data as Data : nil
    }

    var block: JSONValue {
        ["type": "image", "source": ["type": "base64", "media_type": "image/jpeg", "data": .string(data.base64EncodedString())]]
    }
}
