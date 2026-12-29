import CryptoKit
import Foundation
import RevZeroCore

/// What was measured of a model, and stamps of the model just before and just after. When they differ, somebody changed it
/// meanwhile.
nonisolated struct Measured: Codable, Hashable, Sendable {
    var text: String
    var before: UInt64
    var after: UInt64
}

/// What an agent keeps of its earlier turns beside the words that were said: the files and values it changed, and what it
/// measured last. It is told of them when a turn begins, and it is always said whether they still hold. It never counts as
/// having read the model, so nothing can be changed on the strength of it.
nonisolated struct Recollection: Codable, Hashable, Sendable {
    struct Change: Codable, Hashable, Sendable {
        /// A file by its path, or a value by its name after a `=`.
        var name: String
        /// What it left there. `nil` when somebody else may have changed it at the same moment.
        var stamp: UInt64?
    }

    /// The newest last.
    private(set) var changes: [Change] = []
    private(set) var measured: Measured?

    /// The older ones are told by the conversation, if by anything.
    private static let mostChanges = 24
    /// Longer than any report but one with very many findings.
    private static let longest = 2_000

    mutating func changed(_ name: String, to stamp: UInt64?) {
        changes.removeAll { $0.name == name }
        changes = changes.suffix(Self.mostChanges - 1) + [Change(name: name, stamp: stamp)]
    }

    mutating func measured(_ new: Measured) {
        measured = new
        if new.text.count > Self.longest { measured?.text = new.text.prefix(Self.longest) + " …" }
    }
}

extension Recollection {
    /// What a tool did, for whoever ran it. `began` is what the agent had done and seen before, and `now` the view it works in.
    mutating func take(_ result: ToolResult, _ work: TurnWork, since began: TurnWork, in now: ModelPage.Reading) {
        var names = work.own(since: began).flatMap(\.names)
        // It took its newest change back, which changed the same things again.
        if let last = began.own.last, !work.own.contains(where: { $0.version == last.version }) { names += last.names }
        for name in names {
            // Only while nobody else has changed it since it was the agent's.
            let isOwn = now.versions[name] == work.seen?[name]
            changed(name, to: isOwn ? now.stamp(of: name) : nil)
        }
        if let new = result.measured { measured(new) }
    }

    /// For the agent whose it is, at the start of a turn. `nil` when there is nothing to tell.
    func words(in model: ModelPage.Reading) -> String? {
        func told(_ change: Change) -> String {
            let name = change.name.hasPrefix("=") ? "the value \(change.name.dropFirst())" : change.name
            return switch leftSince(left: change.stamp, now: model.stamp(of: change.name)) {
            case .asLeft: "\(name) (still as you left it)"
            case .changed: "\(name) (changed again since)"
            // A value that nobody sets any more is the one in the model's text.
            case .gone: change.name.hasPrefix("=") ? "\(name) (as the model text says again)" : "\(name) (no longer there)"
            }
        }
        var lines: [String] = []
        if !changes.isEmpty { lines.append("You changed: \(changes.map(told).joined(separator: "; ")).") }
        if let measured {
            let holds = stillMeasures(before: measured.before, after: measured.after, now: model.stamp)
            lines.append((holds ? "You measured this last, and the model is the same now:" : "You measured this last, but the model has changed since. Measure again before you rely on a number:") + "\n\(measured.text)")
        }
        guard !lines.isEmpty else { return nil }
        return "<your_earlier_work>\nFrom the app: what you did in earlier turns here.\n\(lines.joined(separator: "\n"))\n</your_earlier_work>"
    }
}

extension ModelPage.Reading {
    /// The same for the same texts and values, also after the app was closed. A model that was changed and changed back is
    /// the same model.
    var stamp: UInt64 {
        var hash = SHA256()
        var said = files.sorted { $0.key < $1.key }.map { ($0.key, $0.value) }
        said += project.overrides.sorted { $0.key < $1.key }.map { ("=\($0.key)", $0.value) }
        // What stands beside the first thing is measured with it.
        for item in items {
            said.append(("+\(item.item)", "\(item.model) \(item.place ?? [])"))
            said += item.values.sorted { $0.name < $1.name }.map { ("+\(item.item)=\($0.name)", $0.literal) }
        }
        for (name, text) in said {
            // With its length, so that no two models run together into one.
            for part in [name, text] {
                hash.update(data: Data("\(part.utf8.count) ".utf8))
                hash.update(data: Data(part.utf8))
            }
        }
        return Self.short(hash.finalize())
    }

    /// Of one file, or of one value by its name after a `=`. `nil` when there is none, or it has the value of the model's text.
    func stamp(of name: String) -> UInt64? {
        let text = name.hasPrefix("=") ? project.overrides[String(name.dropFirst())] : files[name]
        return text.map { Self.short(SHA256.hash(data: Data($0.utf8))) }
    }

    private static func short(_ digest: SHA256.Digest) -> UInt64 { digest.prefix(8).reduce(0) { $0 << 8 | UInt64($1) } }
}
