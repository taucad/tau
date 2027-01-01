import Foundation
import RevZeroCore

nonisolated struct ToolCall: Codable, Sendable {
    var id: String
    var name: String
    /// `nil` when the reply ended before the input was complete.
    var input: JSONValue?
}

/// One finished reply. `content` is what goes back to the model, in the one form that `seal_request` takes.
nonisolated struct Reply: Sendable {
    var content: [JSONValue] = []
    var text = ""
    var calls: [ToolCall] = []
    var stopReason: String?
    /// `nil` when the reply did not come from Tau.
    var made: Made?
}

nonisolated extension Reply {
    init(_ whole: WholeReply, made: Made) throws {
        func read<Value: Decodable>(_ json: String) throws -> Value { try JSONDecoder().decode(Value.self, from: Data(json.utf8)) }
        content = try read(whole.content)
        text = whole.text
        calls = try whole.calls.map { ToolCall(id: $0.id, name: $0.name, input: try $0.input.map(read)) }
        stopReason = whole.stopReason
        self.made = made
    }

    /// The answer as it goes into the conversation.
    var message: JSONValue {
        var message: [String: JSONValue] = ["role": "assistant", "content": .array(content.isEmpty ? [["type": "text", "text": "Done."]] : content)]
        if let made { message["made"] = ["model": .string(made.model), "after": .string(made.after)] }
        return .object(message)
    }
}

nonisolated enum GatewayError: LocalizedError {
    /// `name` is what Tau's name for the refusal means, and `backIn` in how many seconds Tau says that the model answers again.
    case status(Int, String?, name: RefusalName = .other, backIn: UInt64? = nil)
    /// The account has too little for this request, which would have set aside `needs`.
    case credit(needs: Int64?)
    case stream(String?, name: RefusalName = .other, backIn: UInt64? = nil)
    case unfinished

    var errorDescription: String? {
        switch self {
        case .status(let code, let reason, _, _): gatewayWords(status: UInt16(clamping: code), reason: reason)
        case .credit: gatewayWords(status: 402, reason: nil)
        case .stream(let reason, let name, let backIn): faultWords(fault: .Stopped(reason: reason, name: name, backIn: backIn))
        case .unfinished: faultWords(fault: .Unfinished)
        }
    }

    init(_ fault: ReplyFault) {
        self = switch fault {
        case .Stopped(let reason, let name, let backIn): .stream(reason, name: name, backIn: backIn)
        case .Unfinished: .unfinished
        }
    }
}

nonisolated extension Error {
    /// Which of the faults it is that the core tells apart. What follows from it is the core's to say (`failing.rs`).
    var answerFault: AnswerFault {
        switch self as any Error {
        case is CancellationError: .cancelled
        case let error as URLError where error.code == .cancelled: .lineCut
        case let error as URLError: .line(isOffline: error.code == .notConnectedToInternet)
        case AccountError.signedOut: .signedOut
        case AccountError.unreachable: .unreachable
        case is AccountError: .account
        case is PermissionError: .notAllowed
        case GatewayError.credit: .noCredit
        case GatewayError.status(let code, _, let name, _): refusalFault(code: UInt16(clamping: code), name: name)
        // A line of a stream has no status.
        case GatewayError.stream(_, let name, _): refusalFault(code: 0, name: name)
        case GatewayError.unfinished: .unfinished
        default: .other
        }
    }

    /// In how many seconds Tau says that the model answers again.
    var backIn: UInt64? {
        switch self as any Error {
        case GatewayError.status(_, _, _, let backIn), GatewayError.stream(_, _, let backIn): backIn
        default: nil
        }
    }
}

/// Nothing was sent, because the person has not allowed the company yet, or because nobody knows which one it is. The core
/// decides it (`request_goes`) and has the words.
nonisolated enum PermissionError: LocalizedError {
    case missing(String)
    case unnamed

    var errorDescription: String? {
        switch self {
        case .missing: consentQuestion()
        case .unnamed: unnamedWords()
        }
    }

    /// Throws unless a request may go to this company.
    static func check(_ company: String?, allowed: Set<String>) throws {
        switch requestGoes(isNamed: company != nil, isAllowed: company.map(allowed.contains) == true) {
        case .goes: return
        case .asks: throw PermissionError.missing(company ?? "")
        case .unnamed: throw PermissionError.unnamed
        }
    }
}

/// Tau's model gateway, streamed and billed to the signed-in account. The core writes what is sent (`sealing.rs`,
/// `wire.rs`) and reads what arrives (`reply.rs`). Here is only the connection.
nonisolated enum Gateway {
    /// Whether the app can put a request in the form this model takes.
    static func speaks(to model: String) -> Bool { wireOf(model: model) != nil }

    /// `body` is composed for Anthropic's Messages wire, whichever model it is for. It can hold pictures, so all of this is
    /// away from the main actor.
    @concurrent static func reply(
        to body: JSONValue, token: String, for work: RequestOrigin, onText: @MainActor @Sendable (String) -> Void
    ) async throws -> Reply {
        // The core has no way out for what is said to a model on this device.
        guard let sealed = sealRequest(composed: String(decoding: try JSONEncoder().encode(body), as: UTF8.self)) else {
            throw DeviceModelError.cannotAnswer("This model answers only on the device it is on.")
        }
        var request = URLRequest(url: Configuration.api.appending(path: sealed.path))
        request.httpMethod = "POST"
        request.timeoutInterval = 300
        for (name, value) in sealed.headers { request.setValue(value, forHTTPHeaderField: name) }
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.setValue(UUID().uuidString, forHTTPHeaderField: "x-tau-attempt-id")
        request.setValue(work.kernel, forHTTPHeaderField: "x-tau-kernel")
        if let project = work.project?.uuidString {
            request.setValue(projectLabel(id: project), forHTTPHeaderField: "x-tau-project-id")
            request.setValue(agentLabel(id: project, agent: work.agent), forHTTPHeaderField: "x-tau-chat-id")
        }
        request.httpBody = Data(sealed.body.utf8)

        let (bytes, response) = try await URLSession.shared.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            var data = Data()
            for try await byte in bytes.prefix(16_384) { data.append(byte) }
            let answer = String(decoding: data, as: UTF8.self)
            if status == 402 { throw GatewayError.credit(needs: readCreditNeeded(answer: answer)) }
            throw GatewayError.status(status, gatewayReason(answer: answer), name: gatewayRefusal(answer: answer), backIn: gatewayBackIn(answer: answer))
        }
        let reader = ReplyReader(wire: sealed.wire)
        do {
            for try await line in bytes.lines {
                let arrived = try reader.take(line: line)
                if let text = arrived.text { await onText(text) }
                if arrived.isOver { break }
            }
            return try Reply(reader.end(), made: sealed.made)
        } catch let fault as ReplyFault {
            throw GatewayError(fault)
        }
    }
}
