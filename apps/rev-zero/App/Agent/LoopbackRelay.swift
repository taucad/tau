import Foundation
import Network

/// Answers one kind of request on this phone's loopback address: the sign-in redirect, sent on to the app.
///
/// It listens on 127.0.0.1 only and only while the sign-in sheet is open. The code it passes on is useless
/// without the verifier, which never leaves the app.
nonisolated final class LoopbackRelay: Sendable {
    let port: UInt16
    private let listener: NWListener
    private static let queue = DispatchQueue(label: "com.taucad.tau.revzero.sign-in")

    private init(listener: NWListener, port: UInt16) {
        self.listener = listener
        self.port = port
    }

    static func start() async throws -> LoopbackRelay {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        let listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { answer($0) }
        let states = AsyncStream<NWListener.State> { continuation in
            listener.stateUpdateHandler = { continuation.yield($0) }
        }
        listener.start(queue: queue)
        for await state in states {
            switch state {
            case .ready:
                guard let port = listener.port?.rawValue else { throw AccountError.unreachable }
                return LoopbackRelay(listener: listener, port: port)
            case .failed(let error): throw error
            case .cancelled: throw CancellationError()
            default: continue
            }
        }
        throw CancellationError()
    }

    func stop() { listener.cancel() }

    private static func answer(_ connection: NWConnection) {
        connection.start(queue: queue)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { data, _, _, _ in
            let line = data.flatMap { String(data: $0, encoding: .utf8) }?.split(separator: "\r\n").first ?? ""
            let target = line.split(separator: " ").dropFirst().first ?? ""
            let query = target.hasPrefix("/cb/") ? target.split(separator: "?", maxSplits: 1).dropFirst().first : nil
            let head = query.map { "302 Found\r\nLocation: revzero://signed-in?\($0)" } ?? "404 Not Found"
            let response = "HTTP/1.1 \(head)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
        }
    }
}
