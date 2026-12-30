import Foundation
import RevZeroCore

/// Reads one exact version of a repository straight from github.com. Nothing of it passes through Tau.
///
/// `VersionReader` in the core says what to ask for, and uses nothing whose hash is not the one it asked for.
nonisolated struct GitHubVersion: Sendable {
    /// Where the repository is now.
    struct Address: Hashable, Sendable {
        var owner: String
        var name: String
    }

    /// Something that opens the person's private repositories, as it is at that moment: it does not last long.
    typealias Token = @Sendable () async throws -> String?

    var address: Address
    var token: Token?

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 20
        configuration.timeoutIntervalForResource = 120
        configuration.httpShouldSetCookies = false
        return URLSession(configuration: configuration)
    }()

    /// The repository with this number, which it keeps when it is renamed.
    static func find(_ repository: String, token: Token? = nil) async throws -> GitHubVersion {
        guard let url = URL(string: "https://api.github.com/repositories/\(repository)") else { throw LinkError.missing }
        var request = URLRequest(url: url)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        if let token = try await token?() { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        let (data, response) = try await session.data(for: request)
        try check(response)
        guard let answer = try? JSONDecoder().decode(JSONValue.self, from: data), let owner = answer["owner"]?["login"]?.string, let name = answer["name"]?.string else {
            throw LinkError.unreachable
        }
        return GitHubVersion(address: Address(owner: owner, name: name), token: token)
    }

    /// Everything the model needs of a version, or what stands in the way (`VersionReader.tree`).
    func read(_ version: String, folder: String) async throws -> VersionReader {
        let reader = try VersionReader(version: version, folder: folder)
        while let request = reader.request() {
            let answer = try await answer(to: request)
            try Task.checkCancellation()
            try reader.receive(answer: answer)
        }
        return reader
    }

    /// What GitHub says to a request in Git's own form. `service` is `git-receive-pack` for sending.
    func answer(to body: Data, from service: String = "git-upload-pack") async throws -> Data {
        let parts = [address.owner, "\(address.name).git", service]
        guard let host = URL(string: "https://github.com") else { throw LinkError.unreachable }
        var request = URLRequest(url: parts.reduce(host) { $0.appending(path: $1) })
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/x-\(service)-request", forHTTPHeaderField: "Content-Type")
        request.setValue("application/x-\(service)-result", forHTTPHeaderField: "Accept")
        // Sending has only the first version of the protocol.
        if service == "git-upload-pack" { request.setValue("version=2", forHTTPHeaderField: "Git-Protocol") }
        if let token = try await token?() {
            request.setValue("Basic \(Data("x-access-token:\(token)".utf8).base64EncodedString())", forHTTPHeaderField: "Authorization")
        }
        // By way of a file, so that an answer which is too large never fills the memory.
        let (file, response) = try await Self.session.download(for: request)
        defer { try? FileManager.default.removeItem(at: file) }
        try Self.check(response)
        guard packedVersionFits(size: try file.resourceValues(forKeys: [.fileSizeKey]).fileSize.map(Int64.init)) else { throw VersionError.TooLarge }
        return try Data(contentsOf: file)
    }

    private static func check(_ response: URLResponse) throws {
        switch githubAnswer(status: (response as? HTTPURLResponse).map { Int64($0.statusCode) }) {
        case .whole: break
        case .missing: throw LinkError.missing
        case .busy: throw LinkError.busy
        case .unreachable: throw LinkError.unreachable
        }
    }
}

typealias LinkError = LinkTrouble

nonisolated extension LinkTrouble: @retroactive Error {}

nonisolated extension LinkTrouble: @retroactive LocalizedError {
    public var errorDescription: String? { linkTroubleWords(trouble: self) }
}
