import RevZeroCore

/// What a project says of its parts, its purchases and who makes or sells them (docs/decisions/bill-of-materials.md). The core
/// reads, writes and brings together the file.
nonisolated enum PartFacts {
    static let file = "bom.json"
    /// Given to no one on purpose.
    static let nobody = "nobody"
}

nonisolated extension BomRefusal {
    /// For the person.
    var words: String {
        switch self {
        case .unread(why: .newer): "A newer version of Rev0 wrote this. Update the app to change it."
        case .unread(why: .broken): "What this project says of its parts cannot be read. Start it again in the list of what to buy and make."
        case .full: "This project has no room for more words about its parts. Take some away first."
        case .long: "That is too long."
        case .noPiece: "The model has no such part any more."
        case .unclear(word: "url", _): "A link begins with https://."
        case .unclear(word: "pack", _), .unclear(word: "count", _): "That has to be a whole number, 1 or more."
        case .unclear(word: "name", _): "There is one of that name already. Take another name."
        case .unclear: "That could not be done. Try again."
        }
    }

    /// For the assistant.
    var told: String {
        switch self {
        case .unread(why: .newer): "bom.json was written by a newer version of the app, so it cannot be changed here. Tell the person to update the app."
        case .unread(why: .broken): "bom.json is not a table of facts. The person can start it again in the list of what to buy and make."
        case .full: "There is no room for more facts. Take some back first."
        case .long: "A name or a text is too long."
        case .noPiece(let names): "The model has no part called \(names.joined(separator: ", ")). Take the names that find_part with needed gives."
        case .unclear(let word, let value): "“\(value)” cannot be said as \(word)."
        }
    }
}
