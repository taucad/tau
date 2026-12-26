import DeviceModels
import Foundation
import MLX

// Runs a language model on a Mac with the app's own code. The folder holds the model's files, `tokens.check.json` and
// `chat.json`; `fetch.sh` fills one.
//
//   tell check  <folder>                                       the tokenizer against its known answers
//   tell answer <folder> [--schema <file>] < prompt            one reply, with its speed
//   tell bench  <folder> --requests <file> --profile <file> [--cycles <n>] --out <file>
//                                                              every request, and what loading leaves in memory

struct Request: Codable {
    var id, ask: String
    /// What the part should have, for whoever builds the replies.
    var bodies: Int
    var size: [Double]
}

struct Profile: Decodable {
    var instructions: [String]
    var examples: [ChatTurn]
    var schema: String?
    var reply: Int
    var temperature: Float
}

struct Result: Encodable {
    var request: Request
    var text: String
    var finished, valid: Bool
    var promptTokens, replyTokens: Int
    var promptSeconds, seconds: Double
}

struct Report: Encodable {
    var model: String
    var loadSeconds: Double
    /// In bytes: with the model at rest, at the most, and after each time it was unloaded.
    var active, peak: Int
    var left: [Int] = []
    var results: [Result] = []
}

struct Failure: Error, CustomStringConvertible { var description: String }

let arguments = Array(CommandLine.arguments.dropFirst())
let clock = ContinuousClock()

/// Not `print`, which holds back what it says when it writes to a log.
func say(_ line: String) { FileHandle.standardOutput.write(Data((line + "\n").utf8)) }

func option(_ name: String) -> String? {
    arguments.firstIndex(of: name).flatMap { $0 + 1 < arguments.count ? arguments[$0 + 1] : nil }
}

func file(_ name: String) throws -> URL {
    guard let path = option(name) else { throw Failure(description: "\(name) is missing") }
    return URL(filePath: path)
}

func read<T: Decodable>(_ type: T.Type, from url: URL) throws -> T {
    try JSONDecoder().decode(type, from: Data(contentsOf: url))
}

func rate(_ tokens: Int, _ seconds: Double) -> String { seconds > 0 ? String(format: "%.1f", Double(tokens) / seconds) : "-" }

func speed(_ answer: LanguageRuntime.Answer) -> String {
    "\(answer.promptTokens) tokens read at \(rate(answer.promptTokens, answer.promptSeconds))/s, "
        + "\(answer.replyTokens) written at \(rate(answer.replyTokens, answer.seconds - answer.promptSeconds))/s"
}

func isJSON(_ text: String) -> Bool { (try? JSONSerialization.jsonObject(with: Data(text.utf8))) != nil }

func check(_ folder: URL) throws {
    let tokenizer = try BPETokenizer(contentsOf: folder.appending(component: "tokenizer.json"))
    let check = try TokenCheck(contentsOf: folder.appending(component: "tokens.check.json"))
    let faults = check.faults(of: tokenizer)
    for line in faults {
        say("wrong: \(line.text.debugDescription)\n  \(tokenizer.tokens(line.text, marks: true))\n  \(line.tokens)")
    }
    say("tokenizer: \(check.lines.count - faults.count) of \(check.lines.count) lines right")
    guard faults.isEmpty, !check.lines.isEmpty else { throw Failure(description: "the tokenizer is wrong") }
}

func load(_ runtime: LanguageRuntime, _ folder: URL) async throws -> Double {
    let start = clock.now
    try await runtime.load(from: folder, chat: read(ChatFormat.self, from: folder.appending(component: "chat.json")), cache: 32 << 20)
    return (clock.now - start) / .seconds(1)
}

func answer(_ folder: URL) async throws {
    let runtime = LanguageRuntime()
    let schema = try option("--schema").map { try String(contentsOf: URL(filePath: $0), encoding: .utf8) }
    let prompt = String(decoding: FileHandle.standardInput.readDataToEndOfFile(), as: UTF8.self)
    say("loaded in \(try await load(runtime, folder)) s")
    let answer = try await runtime.answer([ChatTurn(.user, prompt)], schema: schema, limit: 2_000, temperature: 0) { _ in true }
    say(answer.text)
    say(speed(answer))
    if schema != nil, !isJSON(answer.text) { throw Failure(description: "the reply is not JSON") }
}

func bench(_ folder: URL) async throws {
    let requests = try read([Request].self, from: file("--requests"))
    let profile = try read(Profile.self, from: file("--profile"))
    let out = try file("--out")
    let runtime = LanguageRuntime()
    let seconds = try await load(runtime, folder)
    var report = Report(model: folder.lastPathComponent, loadSeconds: seconds, active: Memory.activeMemory, peak: 0)
    say("loaded in \(seconds) s")
    let start = [ChatTurn(.system, profile.instructions.joined(separator: "\n\n"))] + profile.examples
    for request in requests {
        let answer = try await runtime.answer(
            start + [ChatTurn(.user, request.ask)], schema: profile.schema, limit: profile.reply, temperature: profile.temperature
        ) { _ in true }
        let result = Result(
            request: request, text: answer.text, finished: answer.finished, valid: isJSON(answer.text),
            promptTokens: answer.promptTokens, replyTokens: answer.replyTokens,
            promptSeconds: answer.promptSeconds, seconds: answer.seconds
        )
        report.results.append(result)
        say("\(request.id): \(speed(answer))\(answer.finished ? "" : ", cut off")")
    }
    report.peak = Memory.peakMemory
    await runtime.unload()
    report.left.append(Memory.activeMemory)
    for _ in 1 ..< max(1, option("--cycles").flatMap(Int.init) ?? 1) {
        _ = try await load(runtime, folder)
        await runtime.unload()
        report.left.append(Memory.activeMemory)
    }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    try encoder.encode(report).write(to: out)
    say("memory: \(report.active >> 20) MB at rest, \(report.peak >> 20) MB at most, left after unloading: \(report.left)")
    // A finished reply is held to the schema, so anything else is a fault here and not the model's.
    if profile.schema != nil, let bad = report.results.first(where: { $0.finished && !$0.valid }) {
        throw Failure(description: "\(bad.request.id): the reply is not JSON")
    }
    if let most = report.left.max(), most > 16 << 20 { throw Failure(description: "unloading leaves \(most) bytes behind") }
}

do {
    guard arguments.count > 1 else { throw Failure(description: "usage: tell check|answer|bench <folder>") }
    let folder = URL(filePath: arguments[1])
    switch arguments[0] {
    case "check": try check(folder)
    case "answer": try await answer(folder)
    case "bench": try await bench(folder)
    default: throw Failure(description: "tell cannot \(arguments[0])")
    }
} catch {
    say("failed: \(error)")
    exit(1)
}
