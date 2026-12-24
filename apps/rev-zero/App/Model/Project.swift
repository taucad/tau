import Foundation

/// A project as the app lists and saves it. The model's own text is a separate `main.scad`, so a
/// project folder can later be a Git repository without a change of format.
nonisolated struct Project: Codable, Identifiable, Hashable, Sendable {
    var id: UUID
    var name: String
    var createdAt: Date
    var updatedAt: Date
    /// Values the person or the assistant set over the model's own, by parameter name.
    var overrides: [String: String] = [:]
    var chat: [ChatEntry] = []

    init(name: String) {
        id = UUID()
        self.name = name
        createdAt = .now
        updatedAt = .now
    }
}

nonisolated struct ChatEntry: Codable, Identifiable, Hashable, Sendable {
    enum Role: String, Codable, Sendable { case person, assistant, problem }

    var id = UUID()
    var role: Role
    var text: String
}
