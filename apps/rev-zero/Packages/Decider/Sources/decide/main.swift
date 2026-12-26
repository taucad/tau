import Decider
import Foundation

// Reads questions, one JSON object a line, and writes each answer with its likelihoods. The last lines say how long it
// took and, where the questions come with their answers, how many were right.
//
//   {"question": "…", "text": "…", "options": ["what the first means", "what the second means"], "answer": 0}
//
// Usage: decide [--least <right answers>] < questions.jsonl

struct Query: Decodable {
    var question: String
    var text: String
    var options: [String]
    var answer: Int?
}

let clock = ContinuousClock()
var (asked, right) = (0, 0)
var times: [Duration] = []
do {
    let started = clock.now
    await Decider.shared.prepare()
    print("ready in \(clock.now - started)")
    while let line = readLine() {
        let query = try JSONDecoder().decode(Query.self, from: Data(line.utf8))
        let options = query.options.enumerated().map { Option(String($0), $1) }
        let start = clock.now
        let decision = try await Decider.shared.choose(query.question, about: query.text, among: options)
        times.append(clock.now - start)
        print(decision.best, decision.likelihoods.map { String(format: "%.3f", $0) }.joined(separator: " "), query.text)
        guard let answer = query.answer else { continue }
        asked += 1
        if decision.best == String(answer) { right += 1 }
    }
    times.sort()
    if !times.isEmpty { print("time: half within \(times[times.count / 2]), longest \(times[times.count - 1])") }
    if asked > 0 { print("right: \(right) of \(asked)") }
    let arguments = CommandLine.arguments
    let least = arguments.firstIndex(of: "--least").flatMap { $0 + 1 < arguments.count ? Int(arguments[$0 + 1]) : nil } ?? 0
    exit(right >= least ? 0 : 1)
} catch {
    print("failed: \(error)")
    exit(1)
}
