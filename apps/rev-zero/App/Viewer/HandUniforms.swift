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

/// All that marks a part that is in a hand, that answers one or that is selected, in the view's points.
nonisolated struct HandMarks {
    var strokes: [HandStroke] = []
    /// The ring where the part was taken and the line to the finger, once it is in a hand.
    var ring: HandUniforms?
}

/// A line with round ends, under the ring.
nonisolated struct HandStroke {
    var points: [SIMD2<Float>]
    var width: Float
    /// From 0 to 1.
    var strength: Float = 1
    /// In the colour of a part that is in a hand, and not in that of the lines of a drawing.
    var isAccent = false
}

/// Laid out like `Stroke` in Hand.metal. In pixels, from the top left.
nonisolated struct StrokeUniforms {
    var viewport: SIMD2<Float>
    var width: Float
    /// From the first point to the last.
    var length: Float
    var color: SIMD4<Float>
    var halo: SIMD4<Float>
    var count: UInt32
}
