#if DEBUG
import Foundation
import RevZeroCore

/// Puts real requests to a real model and writes down what happened. CI runs it on demand; debug builds only.
///
/// `REV_ZERO_TRIAL_KEY` holds the provider's key, and `REV_ZERO_TRIAL_DOLLARS` what a run may cost. The key is only
/// ever sent to the provider: it is not printed, stored or recorded.
enum Trial {
    nonisolated static let key = ProcessInfo.processInfo.environment["REV_ZERO_TRIAL_KEY"].flatMap { $0.isEmpty ? nil : $0 }
    private static let limit = ProcessInfo.processInfo.environment["REV_ZERO_TRIAL_DOLLARS"].flatMap(Double.init) ?? 5

    /// What one request came to.
    private struct Record: Encodable {
        var request: String
        var reply = ""
        var problem: String?
        var calls: [String] = []
        /// Each time the app checked before the request could end. The first is what the person would have been given
        /// without that check.
        var checks: [Check] = []
        /// The model at the end, measured once more with nothing expected of it.
        var after = ""
        var dollars = 0.0
        var seconds = 0.0
        var files: [String: String] = [:]
        var transcript: [JSONValue] = []
    }
    private struct Check: Encodable {
        var verdict: String
        var findings: String
    }
    private struct OverBudget: LocalizedError { var errorDescription: String? { "The trial has spent what it may." } }

    private static var record: Record?
    private static var spent = 0.0

    static func run(in app: AppModel) async {
        guard key != nil else { return print("demo failed: no key for the trial") } // lint: allow read by CI
        for (index, item) in requests.enumerated() where spent < limit {
            let name = "trial-\(String(format: "%02d", index + 1))"
            var known = Set(app.projects.map(\.id))
            if let start = item.start {
                do { try await app.create(named: name) } catch { print("trial: \(error)"); continue } // lint: allow read by CI
                app.document?.write(start)
                await app.document?.settled()
                known = Set(app.projects.map(\.id)).subtracting([app.document?.id].compactMap(\.self))
            }
            for (turn, words) in item.words.enumerated() where spent < limit {
                await ask(words, as: "\(name)-\(turn + 1)", in: app)
            }
            await app.close()
            for project in app.projects where !known.contains(project.id) { await app.delete(project) }
        }
        print("trial: \(spent.formatted(.number.precision(.fractionLength(2)))) dollars") // lint: allow read by CI
        print("demo ready: trial") // lint: allow read by CI
    }

    private static func ask(_ words: String, as name: String, in app: AppModel) async {
        let clock = ContinuousClock()
        let started = clock.now
        let before = spent
        record = Record(request: words)
        album = name
        app.agent.send(words)
        while app.agent.isWorking { try? await Task.sleep(for: .milliseconds(100)) }
        guard var record else { return }
        record.reply = app.agent.reply
        record.problem = app.agent.problem
        record.seconds = Double((clock.now - started).components.seconds)
        record.dollars = spent - before
        if let document = app.document {
            await document.settled()
            record.files = document.files
            let last = try? await document.engine.inspect(source: document.source, overrides: document.overrideList, expected: nil)
            record.after = document.failure ?? last?.report ?? "It could not be measured."
            if let picture = document.scene.flatMap({ app.renderer?.thumbnail(of: $0, size: 512) }) { save(picture, as: "\(name).png") }
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        if let data = try? encoder.encode(record) { save(data, as: "\(name).json") }
        let checks = record.checks.map(\.verdict).joined(separator: " → ")
        print("trial: \(name) [\(checks)] \(record.calls.count) calls, \(Int(record.seconds)) s, \(record.problem ?? "no problem"): \(words)") // lint: allow read by CI
        self.record = nil
    }

    // MARK: - What the loop reports

    /// Called before each request to the model.
    static func asked(_ messages: [JSONValue]) throws {
        guard key != nil else { return }
        if spent >= limit { throw OverBudget() }
        record?.transcript = messages.map(written)
    }

    static func checked(_ check: ModelCheck) {
        record?.checks.append(Check(verdict: "\(check.verdict)", findings: check.text))
    }

    static func called(_ name: String) { record?.calls.append(name) }

    /// Adds up the cost from the usage each reply reports.
    static func saw(_ event: JSONValue) {
        guard key != nil, let usage = event["message"]?["usage"] ?? event["usage"] else { return }
        func dollars(_ name: String, _ perMillion: Double) -> Double {
            if case .number(let tokens) = usage[name] { tokens * perMillion / 1_000_000 } else { 0 }
        }
        // The first event counts what was read, the last what was written.
        if event["type"]?.string == "message_start" {
            spent += dollars("input_tokens", 4) + dollars("cache_creation_input_tokens", 5) + dollars("cache_read_input_tokens", 0.2)
        } else {
            spent += dollars("output_tokens", 20)
        }
    }

    private static var album = ""

    /// Without the pictures, which go into files of their own the first time they are met.
    private static func written(_ value: JSONValue) -> JSONValue {
        switch value {
        case .array(let items): return .array(items.map(written))
        case .object(let members):
            if members["type"]?.string == "base64", let data = members["data"]?.string {
                let name = "\(album)-seen-\(String(data.hashValue, radix: 36, uppercase: false).suffix(6)).jpg"
                if !FileManager.default.fileExists(atPath: URL.documentsDirectory.appending(path: name).path), let picture = Data(base64Encoded: data) {
                    save(picture, as: name)
                }
                return .string(name)
            }
            return .object(members.filter { $0.key != "signature" }.mapValues(written))
        default: return value
        }
    }

    private static func save(_ data: Data, as name: String) {
        do { try data.write(to: .documentsDirectory.appending(path: name)) } catch { print("trial: \(name) not saved: \(error)") } // lint: allow read by CI
    }

    // MARK: - The requests

    private struct Item {
        /// The model that is open when the request is made, if any.
        var start: String?
        var words: [String]
    }

    private static let requests = [
        Item(words: ["Make me a coffee mug with a nice handle", "Make it a bit taller and the handle bigger"]),
        Item(words: ["I need a stand for my phone, so I can watch videos while I cook. It has to be able to charge while standing"]),
        Item(words: ["A plant pot with a saucer, with holes so the water can run out"]),
        Item(words: ["A box with a lid that fits snugly, about the size of a deck of cards", "Can you put a small knob on the lid"]),
        Item(words: ["A hook for the wall to hang my headphones, with two screw holes"]),
        Item(words: ["A gear with 20 teeth and an 8 millimeter hole for a shaft"]),
        Item(words: ["A little birdhouse with a round door and a perch and a sloped roof"]),
        Item(words: ["A chess rook"]),
        Item(words: ["Something to hold ten triple A batteries upright on my desk"]),
        Item(words: ["A clip that holds a 6 millimeter cable to the edge of a 25 millimeter thick desk"]),
        Item(words: ["A toy car with four wheels that can turn"]),
        Item(words: ["A little table with a dark wooden top and four shiny brass legs"]),
        // A fault that is there already and that the person does not mention: the handle floats 4 mm from the mug.
        Item(start: Demo.mug, words: ["Make the mug green"]),
        Item(start: Demo.mug, words: ["Make the walls thicker, it feels flimsy"]),
        Item(start: Demo.mug, words: ["The handle has come off, can you fix that"]),
    ]
}
#endif
