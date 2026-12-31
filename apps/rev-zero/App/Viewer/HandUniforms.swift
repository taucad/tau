import CoreGraphics
import simd

/// Laid out like `Mark` in Hand.metal: what is in a hand. In pixels, from the top left.
nonisolated struct HandUniforms {
    var ring: SIMD2<Float>
    var finger: SIMD2<Float>
    var viewport: SIMD2<Float> = .zero
    var radius: Float = 9
    var width: Float = 2.5
    var color = SIMD4<Float>.zero
    var halo = SIMD4<Float>.zero
    var hasLine: UInt32
    var isAtEnd: UInt32

    /// In points, until the size of a point is known.
    init(ring: CGPoint, finger: CGPoint, hasLine: Bool, isAtEnd: Bool) {
        (self.ring, self.finger) = ([Float(ring.x), Float(ring.y)], [Float(finger.x), Float(finger.y)])
        (self.hasLine, self.isAtEnd) = (hasLine ? 1 : 0, isAtEnd ? 1 : 0)
    }
}
