import CoreGraphics
import Metal
import simd

/// One picture of the camera, and where the phone was when it was taken.
struct RoomShot {
    var time: TimeInterval
    /// The camera in the room, in its own terms: X along the long side of its picture and Y up it.
    var camera: simd_float4x4
    /// In the picture's own points, from its top left.
    var focal: SIMD2<Float>
    var centre: SIMD2<Float>
    var size: SIMD2<Float>
    /// The way the screen's right and up run in the camera's terms, by how the phone is held.
    var right: SIMD2<Float> = [1, 0]
    var up: SIMD2<Float> = [0, 1]
    /// ARKit knows where the phone is.
    var isKnown = true
    var luma: any MTLTexture
    var chroma: any MTLTexture
    /// What the textures are made of. It has to outlive the drawing.
    var source: [AnyObject] = []

    /// From the screen's terms to the camera's.
    var hold: simd_float4x4 {
        simd_float4x4([right.x, right.y, 0, 0], [up.x, up.y, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1])
    }

    /// The tangents of the angles from the middle of the screen to its right edge and to its top. The camera's picture
    /// fills the screen, and what the camera looks straight at is in the middle, as RealityKit's own camera has it.
    func reach(aspect: Float) -> SIMD2<Float> {
        let whole = simd_min(centre, size - centre) / focal
        let across = simd_dot(simd_abs(right), whole), upward = simd_dot(simd_abs(up), whole)
        let rise = min(upward, across / aspect)
        return [rise * aspect, rise]
    }

    /// From a place on the screen to a place on the camera's picture, both from 0 to 1 and from the top left.
    func map(reach: SIMD2<Float>) -> simd_float3x3 {
        let scale = SIMD2(focal.x, -focal.y) / size
        let x = 2 * reach.x * right * scale, y = -2 * reach.y * up * scale
        let corner = centre / size + (up * reach.y - right * reach.x) * scale
        return simd_float3x3([x.x, x.y, 0], [y.x, y.y, 0], [corner.x, corner.y, 1])
    }

    /// Where the camera will be, if it goes on as it went since an earlier picture.
    func camera(after seconds: Float, since earlier: RoomShot) -> simd_float4x4 {
        let share = seconds / Float(time - earlier.time)
        let from = simd_quatf(earlier.camera), now = simd_quatf(camera)
        var change = from.inverse * now
        if change.real < 0 { change = simd_quatf(vector: -change.vector) }
        let turn = change.angle > 0.000_01 ? simd_quatf(angle: change.angle * share, axis: change.axis) : simd_quatf(angle: 0, axis: [0, 1, 0])
        var next = simd_float4x4(now * turn)
        next.columns.3 = camera.columns.3 + (camera.columns.3 - earlier.camera.columns.3) * share
        return next
    }

    /// From a place on the screen, as the phone sees it from `later`, to a place on the picture drawn from here.
    ///
    /// The finished picture is taken for a flat sheet that hangs across the view at the model's distance. So the model
    /// stays where it is in the room, whether the phone turns or walks round it. Turning alone would shake it: on
    /// recorded paths of a camera in a hand that was no better than leaving the picture as it is.
    func turned(to later: simd_float4x4, distance: Float, reach: SIMD2<Float>) -> simd_float3x3 {
        let move = (later * hold).inverse * (camera * hold)
        var sheet = simd_float3x3(move.columns.0.xyz, move.columns.1.xyz, move.columns.2.xyz)
        sheet.columns.2 -= move.columns.3.xyz / distance
        let screen = simd_float3x3([2 * reach.x, 0, 0], [0, -2 * reach.y, 0], [-reach.x, reach.y, -1])
        return screen.inverse * sheet.inverse * screen
    }
}

private extension SIMD4<Float> {
    var xyz: SIMD3<Float> { [x, y, z] }
}
