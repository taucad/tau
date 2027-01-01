import Foundation
import Observation
import os
import RevZeroCore

/// Opens a link to one exact version of a project, as Tau makes them on the web.
///
/// The link holds the version's own hash, so what is opened is what the link names, whoever sent it. The person gets a
/// copy, as with an example, and nothing they do changes the version.
@Observable
final class Links {
    /// A link is being read. What is open stays until it is here.
    private(set) var isReading = false
    /// Lets GitHub count the requests for a person instead of for the network they are on.
    @ObservationIgnored var token: GitHubVersion.Token?
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private let log = Logger(subsystem: "com.taucad.revzero", category: "links")

    /// Whether the address is such a link. Any other is left alone.
    @discardableResult func open(_ address: URL, in app: AppModel) -> Bool {
        guard let link = readVersionLink(path: address.path(percentEncoded: false)) else { return false }
        // The last one asked for is the one that is wanted.
        reading?.cancel()
        isReading = true
        reading = Task { [weak self, weak app, token] in
            do {
                guard let account = app?.account else { return }
                let version = switch link.host {
                case .gitHub: try await Self.find(link, token: token, by: Self.ways(app)) { try await Self.read(link, token: $0) }
                case .tau: try await Self.read(link, from: TauCloud(account: account))
                }
                try Task.checkCancellation()
                try await app?.open(version)
            } catch {
                guard !Task.isCancelled else { return }
                self?.log.notice("A link was not opened: \(error, privacy: .public)")
                app?.problem = link.host == .tau ? Self.tauWords(for: error) : Self.words(for: error)
            }
            guard !Task.isCancelled else { return }
            self?.isReading = false
        }
        return true
    }

    func cancel() {
        reading?.cancel()
        isReading = false
    }

    /// Until what was asked for is open, or has failed.
    func settled() async { await reading?.value }

    /// The project at a link, for the parts of its own that it has. Nothing of it is opened.
    func parts(of link: VersionLink, in app: AppModel) async throws -> TheirParts {
        switch link.host {
        case .gitHub: try await Self.find(link, token: token, by: Self.ways(app)) { try await TheirParts(on: link, token: $0) }
        case .tau: try await TheirParts(of: link, from: TauCloud(account: app.account))
        }
    }

    private static func ways(_ app: AppModel?) -> GitHubProjects? { app?.flags.contains(.github) == true ? app?.gitHubProjects : nil }

    /// As anybody may first, and then with each of the person's own accounts, for a repository that not everybody may see.
    /// GitHub decides who that is: the link alone opens nothing.
    private static func find<Found: Sendable>(
        _ link: VersionLink, token: GitHubVersion.Token?, by projects: GitHubProjects?, _ read: (GitHubVersion.Token?) async throws -> Found
    ) async throws -> Found {
        do {
            return try await read(token)
        } catch let refusal where isClosed(refusal) {
            for way in await projects?.ways(into: link.repository) ?? [] {
                do { return try await read(way) } catch where isClosed(error) || error is AccountError { continue }
            }
            throw refusal
        }
    }

    private nonisolated static func isClosed(_ error: any Error) -> Bool {
        switch error {
        case LinkError.missing, LinkError.busy: true
        default: false
        }
    }

    @concurrent private nonisolated static func read(_ link: VersionLink, token: GitHubVersion.Token?) async throws -> LinkedProject {
        let place = try await GitHubVersion.find(link.repository, token: token)
        return try project(in: try await place.read(link.version, folder: link.folder), of: link, else: place.address.name)
    }

    /// Tau answers whoever may open the project, and what it sends is checked against the link like anything else.
    @concurrent private nonisolated static func read(_ link: VersionLink, from cloud: TauCloud) async throws -> LinkedProject {
        let answer = try await cloud.request(
            "v1/projects/\(link.repository)/git/versions/\(link.version)", method: "GET", query: [URLQueryItem(name: "folder", value: link.folder)],
            accepts: "application/x-tau-git-objects"
        )
        guard let answer else { throw PlaceError.unknown }
        return try project(in: try VersionReader.whole(version: link.version, folder: link.folder, answer: answer), of: link, else: "Shared project")
    }

    private nonisolated static func project(in reader: VersionReader, of link: VersionLink, else name: String) throws -> LinkedProject {
        if let finding = reader.tree()?.findings.first { throw LinkError.obstructed(finding: finding) }
        let start = try reader.start(picked: nil)
        guard let entry = start.entry else { throw LinkError.noModel }
        var project = Project(name: start.name ?? link.folder.split(separator: "/").last.map(String.init) ?? name, with: .now)
        project.start = entry
        project.overrides = start.overrides
        return LinkedProject(project: project, files: try reader.files())
    }

    private nonisolated static func tauWords(for error: any Error) -> String {
        switch error {
        case AccountError.signedOut: "Sign in to open this link. The project is kept in Tau."
        case PlaceError.unknown, PlaceError.deleted: "This version is not in Tau any more, or the project is not shared with you."
        case PlaceError.later, is URLError: "Tau could not be reached. Try again."
        default: words(for: error)
        }
    }

    private nonisolated static func words(for error: any Error) -> String {
        switch error {
        case VersionError.Missing: message(for: LinkError.missing)
        case VersionError.Damaged: "What arrived is not the version this link names, so it was not opened."
        case VersionError.TooLarge: "This project is too large to open from a link."
        case VersionError.NoFolder: "This version does not have the project that the link names."
        case VersionError.Obstructed: message(for: LinkError.noModel)
        case is URLError: message(for: LinkError.unreachable)
        default: message(for: error)
        }
    }
}

/// A project as a link names it, before it is saved.
nonisolated struct LinkedProject: Sendable {
    var project: Project
    var files: [ProjectFile]
}

// MARK: - Parts of another project

/// Where a person takes parts from beside the catalogue.
nonisolated enum PartsOrigin: Hashable, Sendable {
    /// Another project on this device.
    case project(UUID)
    case link(VersionLink)
}

/// A project on this device that has parts of its own, with how many in words.
struct ProjectWithParts: Identifiable {
    let project: Project
    let parts: String
    var id: UUID { project.id }
}

/// The parts of another project, and the way to fetch those that are chosen. What to ask for is the core's (`PartsSource`).
nonisolated struct TheirParts: Sendable {
    let source: PartsSource
    /// What that project is called.
    let name: String
    /// The project on this device that it is.
    var project: UUID?
    /// Where its files are fetched from as they are needed. The others have all of them at once.
    private var place: GitHubVersion?

    /// Whether every file is here, so that what the core says of its parts is all there is to say.
    var isWhole: Bool { place == nil }

    init(_ source: PartsSource, of project: Project) { (self.source, name, self.project) = (source, project.name, project.id) }

    /// On GitHub.
    @concurrent init(on link: VersionLink, token: GitHubVersion.Token?) async throws {
        let place = try await GitHubVersion.find(link.repository, token: token)
        name = Self.name(of: link) ?? place.address.name
        source = try PartsSource(link: link, name: name)
        self.place = place
        try await fetch()
    }

    /// In Tau, which answers with all of them.
    @concurrent init(of link: VersionLink, from cloud: TauCloud) async throws {
        let answer = try await cloud.request(
            "v1/projects/\(link.repository)/git/versions/\(link.version)", method: "GET", query: [URLQueryItem(name: "folder", value: partsFolder(link: link))],
            accepts: "application/x-tau-git-objects"
        )
        guard let answer else { throw PlaceError.unknown }
        name = Self.name(of: link) ?? "Shared project"
        source = try PartsSource.whole(link: link, name: name, answer: answer)
    }

    private static func name(of link: VersionLink) -> String? { link.folder.split(separator: "/").last.map(String.init) }

    /// Fetch the files of these parts and of what they need, unless they are here.
    @concurrent func fetch(_ parts: [String]) async throws {
        guard !isWhole, !parts.isEmpty else { return }
        source.choose(parts: parts)
        try await fetch()
    }

    @concurrent private func fetch() async throws {
        while let place, let request = source.request() {
            let answer = try await place.answer(to: request)
            try Task.checkCancellation()
            try source.receive(answer: answer)
        }
    }

    /// Why there is nothing to see, for the person.
    static func words(for error: any Error, at origin: PartsOrigin) -> String {
        partsLostSaid(lost: lost(error, at: origin))
    }

    private static func lost(_ error: any Error, at origin: PartsOrigin) -> PartsLost {
        guard case .link(let link) = origin else { return .unreadable }
        return switch error {
        case AccountError.signedOut: .signedOut
        case PlaceError.unknown, PlaceError.deleted: .notInTau
        case LinkError.busy: .busy
        case LinkError.missing, VersionError.Missing, VersionError.NoFolder: link.host == .tau ? .notInTau : .notOnGitHub
        case VersionError.TooLarge: .tooLarge
        case is VersionError: .damaged
        default: .unreachable
        }
    }
}
