import CryptoKit
import Foundation

/// A report as Tau shows it to others: one version of it, and a link while anyone may open it.
nonisolated struct CloudArtifact: Decodable, Equatable, Sendable {
    var id: String
    var title: String
    var path: String
    var commit: String
    /// Goes up each time a newer version takes the place of the one before.
    var number: Int
    var publishedAt: String
    /// Only while it is shared.
    var link: URL?

    var published: Date { (try? Date(publishedAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))) ?? .distantPast }

    /// The same on every device, so that two of them never show one report twice.
    static func id(of path: String, in project: String) -> String {
        SHA256.hash(data: Data("rev0 report \(project) \(path)".utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
    }
}

/// Where reports are shown to others.
nonisolated protocol ArtifactPlace: Sendable {
    func artifacts(of project: String) async throws -> [CloudArtifact]
    /// `replaces` is the number of the one there is. Only the first is without. A new one is private.
    func publish(_ id: String, of project: String, title: String, path: String, commit: String, replaces: Int?) async throws -> CloudArtifact
    /// Taken back, a link is gone for good. The next one is another.
    func share(_ id: String, of project: String, _ isShared: Bool) async throws -> CloudArtifact
    func remove(_ id: String, of project: String) async throws
}

nonisolated extension TauCloud: ArtifactPlace {
    func artifacts(of project: String) async throws -> [CloudArtifact] {
        struct Answer: Decodable { var artifacts: [CloudArtifact] }
        return try JSONDecoder().decode(Answer.self, from: await request("v1/projects/\(project)/artifacts", method: "GET") ?? Data(#"{"artifacts":[]}"#.utf8)).artifacts
    }

    func publish(_ id: String, of project: String, title: String, path: String, commit: String, replaces: Int?) async throws -> CloudArtifact {
        struct Question: Encodable { var title: String, path: String, commit: String, replaces: Int? }
        let question = try JSONEncoder().encode(Question(title: title, path: path, commit: commit, replaces: replaces))
        return try read(await request("v1/projects/\(project)/artifacts/\(id)", method: "PUT", question))
    }

    func share(_ id: String, of project: String, _ isShared: Bool) async throws -> CloudArtifact {
        try read(await request("v1/projects/\(project)/artifacts/\(id)/link", method: isShared ? "PUT" : "DELETE"))
    }

    func remove(_ id: String, of project: String) async throws { _ = try await request("v1/projects/\(project)/artifacts/\(id)", method: "DELETE") }

    private func read(_ answer: Data?) throws -> CloudArtifact { try JSONDecoder().decode(CloudArtifact.self, from: answer ?? Data()) }
}

/// Which reports are open on top of everything.
struct ReportsInSight: Identifiable, Equatable {
    var project: UUID
    /// One of them, or the list.
    var name: String?
    var id: String { "\(project) \(name ?? "")" }
}

extension AppModel {
    /// Whether a report can have a link, and otherwise what is missing for one.
    enum LinkWay { case ready, signIn, syncing, elsewhere }

    func linkWay(of project: Project) -> LinkWay {
        if project.source != nil { return .elsewhere }
        if project.cloudAccount != nil { return .ready }
        return !account.isSignedIn ? .signIn : flags.contains(.syncing) ? .elsewhere : .syncing
    }

    /// Write a report into an open project, with its PDF. Its next version has it.
    func write(_ draft: ReportDraft, in document: ModelDocument) async throws -> (report: WrittenReport, pages: Int) {
        if let trouble = draft.trouble { throw trouble }
        let (pdf, pages) = try await ReportPages.pdf(of: draft, project: document.project.name)
        let report = try await store.keep(draft, pdf: pdf, in: document.id)
        reportsChanged()
        document.keeper.edited()
        await document.saveNow()
        return (report, pages)
    }

    /// Take a report out of the project, and first from everybody who has a link to it.
    func remove(_ report: WrittenReport, from project: Project) async throws {
        if linkWay(of: project) == .ready, let shown = try await artifact(of: report, in: project) {
            try await artifactPlace.remove(shown.id, of: TauPlace.id(of: project))
        }
        try await store.remove(report, from: project.id)
        reportsChanged()
        guard let document = session(of: project.id)?.document else { return }
        document.keeper.edited()
        await document.saveNow()
    }

    /// What others can see of a report. `nil` when it was never shown to anybody.
    func artifact(of report: WrittenReport, in project: Project) async throws -> CloudArtifact? {
        let place = TauPlace.id(of: project), id = CloudArtifact.id(of: report.path, in: place)
        return try await artifactPlace.artifacts(of: place).first { $0.id == id }
    }

    /// Let anyone with the link see a report as it is now. A link that is there already goes on and shows this from now on.
    func share(_ report: WrittenReport, of project: Project) async throws -> CloudArtifact {
        guard let document = session(of: project.id)?.document else { throw ShareError.closed }
        await document.saveNow()
        // Nobody could open what Tau does not have yet.
        guard let version = await document.keeper.cloudVersion() else { throw ShareError.notSent(document.keeper.trouble?.words) }
        let place = TauPlace.id(of: project), id = CloudArtifact.id(of: report.path, in: place)
        let before = try await artifactPlace.artifacts(of: place).first { $0.id == id }
        if before == nil || before?.commit != version || before?.title != report.title {
            _ = try await artifactPlace.publish(id, of: place, title: report.title, path: report.path, commit: version, replaces: before?.number)
        }
        return try await artifactPlace.share(id, of: place, true)
    }

    /// Nobody can open the link any more. This works for a project that is not open, and without a plan.
    func takeBack(_ report: WrittenReport, of project: Project) async throws -> CloudArtifact? {
        guard let shown = try await artifact(of: report, in: project) else { return nil }
        return shown.link == nil ? shown : try await artifactPlace.share(shown.id, of: TauPlace.id(of: project), false)
    }
}

nonisolated enum ShareError: LocalizedError {
    case closed, notSent(String?)

    var errorDescription: String? {
        switch self {
        case .closed: "Open the project first, so that its newest version can be sent."
        case .notSent(let trouble): trouble ?? "Tau Cloud does not have everything you changed yet. Try again in a moment."
        }
    }
}
