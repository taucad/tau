import ImageIO
import MetalKit

/// A picture for a surface, on the GPU with its smaller copies.
nonisolated final class GPUPicture: Sendable {
    // Written once, here, before anyone else can see it, and only read after that.
    nonisolated(unsafe) let texture: any MTLTexture // lint: allow never written after init
    let byteCount: Int

    /// A repeating surface needs no more, and a photograph straight from a camera would take 200 MB.
    private static let longestSide = 1_024

    init?(_ data: Data, device: any MTLDevice) {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: Self.longestSide,
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let texture = try? MTKTextureLoader(device: device).newTexture(cgImage: image, options: [.SRGB: true, .generateMipmaps: true])
        else { return nil }
        self.texture = texture
        byteCount = texture.allocatedSize
    }
}
