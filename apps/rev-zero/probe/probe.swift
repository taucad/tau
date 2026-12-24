import Foundation
import RealityKit

@MainActor func show(_ entity: Entity, _ depth: Int) {
    var said = ""
    if let body = entity.components[PhysicsBodyComponent.self] { said += " BODY \(body.massProperties.mass) kg \(body.mode)" }
    if let shape = entity.components[CollisionComponent.self] { said += " COLLIDERS \(shape.shapes.count) \(shape.shapes.map(\.bounds.extents))" }
    if entity.components[ModelComponent.self] != nil { said += " model" }
    print(String(repeating: "  ", count: depth) + "\(entity.name): \(type(of: entity))\(said) [\(entity.components.map { "\(type(of: $0))" }.joined(separator: ", "))]")
    entity.children.forEach { show($0, depth + 1) }
}
let files = try FileManager.default.contentsOfDirectory(atPath: ".").filter { $0.contains(".usd") }.sorted()
for file in files {
    print("== \(file)")
    do { show(try await Entity(contentsOf: URL(fileURLWithPath: file)), 1) } catch { print("  failed: \(error)") }
}
