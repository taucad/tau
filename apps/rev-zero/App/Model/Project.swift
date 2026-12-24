import Foundation

/// A project as the app lists and saves it. The model's own text is in files of its own, so a project
/// folder can later be a Git repository without a change of format.
nonisolated struct Project: Codable, Identifiable, Hashable, Sendable {
    var id: UUID
    var name: String
    var createdAt: Date
    var updatedAt: Date
    /// The file the model starts in, when it is not `main.scad`. An assembly starts in a `.usda` file.
    var entry: String?
    /// Values the person or the assistant set over the model's own, by parameter name.
    var overrides: [String: String] = [:]
    var chat: [ChatEntry] = []

    init(name: String, entry: String? = nil) {
        id = UUID()
        self.name = name
        self.entry = entry
        createdAt = .now
        updatedAt = .now
    }

    static let defaultEntry = "main.scad"
    var start: String {
        get { entry ?? Self.defaultEntry }
        set { entry = newValue == Self.defaultEntry ? nil : newValue }
    }
    /// Whether the model is put together from other models.
    var isAssembly: Bool { start.hasSuffix(".usda") }
}

nonisolated struct ChatEntry: Codable, Identifiable, Hashable, Sendable {
    enum Role: String, Codable, Sendable { case person, assistant, problem }

    var id = UUID()
    var role: Role
    var text: String
}
