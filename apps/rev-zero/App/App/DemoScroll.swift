#if DEBUG
import RevZeroCore
import SwiftUI

/// Scrolls through a long conversation as a finger would, and counts how often the ways up and down come and go.
enum DemoScroll {
    static func run(in app: AppModel) async throws {
        for turn in 0..<6 {
            let words = DemoWords.answer(for: turn.isMultiple(of: 2) ? "formatting-lists" : "formatting")
            Demo.script = [Reply(content: [["type": "text", "text": .string(words)]], text: words, stopReason: "end_turn")]
            // Every second one is long enough to be folded.
            try await Demo.play(Array(repeating: "Which sliders are there, and how do I print it?", count: turn.isMultiple(of: 2) ? 1 : 9).joined(separator: " "), in: app)
        }
        try await listen(in: app)
        app.panel = nil
        try await Task.sleep(for: .seconds(1))
        app.showReply()
        try await Task.sleep(for: .seconds(1))
        guard let list = longest() else { return print("demo failed: no list to scroll") } // lint: allow read by CI
        // Back and forth over the line where the end is left.
        await go(list, to: end(of: list), by: 40)
        await settle()
        await go(list, to: end(of: list), by: 40)
        await measure("at the end") {
            await go(list, to: end(of: list) - 168, by: 8)
            for _ in 0..<12 {
                await go(list, to: end(of: list) - 152, by: 8)
                await go(list, to: end(of: list) - 168, by: 8)
            }
        }
        await go(list, to: end(of: list), by: 40)
        await measure("up") { await go(list, to: nil, by: 12) }
        await measure("down") { await go(list, to: .infinity, by: 12) }
        // Changing the look lays everything out again, and the list has to stay at its end, where nothing leads further down.
        for look in [UIUserInterfaceStyle.dark, .light] {
            await go(list, to: end(of: list), by: 40)
            list.window?.overrideUserInterfaceStyle = look
            await settle()
            let gap = Int((list.contentOffset.y - end(of: list)).rounded())
            print("scroll: \(look == .dark ? "to dark" : "to light"): \(gap) past the end, way down \(Ruler.isWayDownOffered), steady: \(abs(gap) <= 2 && !Ruler.isWayDownOffered)") // lint: allow read by CI
        }
        list.window?.overrideUserInterfaceStyle = .unspecified
        // For the photograph, somewhere between.
        await go(list, to: end(of: list) - 600, by: 12)
    }

    /// Whether a conversation comes to rest at its end each time it is opened.
    static func rest(in app: AppModel) async {
        var rests: [Int] = []
        for _ in 0..<8 {
            app.panel = nil
            await pause(700)
            Ruler.steps = []
            app.showReply()
            await pause(1_500)
            guard let list = longest() else { return print("demo failed: no list to scroll") } // lint: allow read by CI
            rests.append(Int((end(of: list) - list.contentOffset.y).rounded()))
        }
        print("scroll steps: opened: \(Ruler.steps.joined(separator: " "))") // lint: allow read by CI
        print("scroll: opened: \(rests) below, way down \(Ruler.isWayDownOffered), steady: \(rests.allSatisfy { abs($0) <= 2 } && !Ruler.isWayDownOffered)") // lint: allow read by CI
    }

    /// How long the app stands still when a long conversation is opened, when an answer in it is written, and when it is scrolled.
    static func time(in app: AppModel) async {
        for turns in [30, 100, 300] {
            app.panel = nil
            await pause(800)
            let have = (app.document?.project.chat.count ?? 0) / 2
            app.document?.note { project in
                for turn in have..<max(turns, have) {
                    project.chat.append(ChatEntry(role: .person, text: Array(repeating: "Which sliders are there?", count: turn % 9 + 1).joined(separator: " ")))
                    project.chat.append(ChatEntry(role: .assistant, text: turn.isMultiple(of: 3) ? DemoWords.answer(for: "formatting-lists") : "It is a little taller now, and it stands on four feet. \(turn)"))
                }
            }
            let opened = await stall { app.panel = .conversation }
            guard let list = longest() else { return print("demo failed: no list to scroll") } // lint: allow read by CI
            var said: Double = 0
            for word in 0..<8 { said = max(said, await stall(300) { app.document?.note { $0.chat[$0.chat.count - 1].text += " more \(word)" } }) }
            var scrolled: Double = 0
            Ruler.isHeld = true
            for _ in 0..<30 { scrolled = max(scrolled, await stall(30) { list.contentOffset.y -= 40 }) }
            Ruler.isHeld = false
            // Up to the first part that is drawn. There more come, and what is in sight stays.
            await go(list, to: nil, by: 60)
            // Out of the hand it comes to rest.
            list.contentOffset.y += 1
            let (height, eye) = (list.contentSize.height, Eye(of: list))
            // A busy Mac lays them out late.
            if turns > 30 { for _ in 0..<200 where list.contentSize.height <= height { await pause(50) } }
            await pause(1_500)
            eye.close()
            let more = list.contentSize.height - height
            print("scroll: earlier words: \(Int(more)) higher, \(Int(eye.moved)) moved, \(Int(list.contentOffset.y - eye.start)) down, way \(eye.way.map { String(Int($0)) }.joined(separator: " ")), steady: \(eye.moved <= 2 && (more > 0 || turns == 30))") // lint: allow read by CI
            print("long: \(turns) turns, \(Int(list.contentSize.height)) high: opened \(Int(opened)) ms, a word \(Int(said)) ms, a step \(Int(scrolled)) ms") // lint: allow read by CI
        }
    }

    /// Sees with every frame how far what is in sight has moved from the end.
    private final class Eye: NSObject {
        let list: UIScrollView
        let start, end: CGFloat
        private(set) var moved: CGFloat = 0
        /// Where it stood, each time it was elsewhere than before.
        private(set) var way: [CGFloat] = []
        private var link: CADisplayLink?

        init(of list: UIScrollView) {
            self.list = list
            start = list.contentOffset.y
            end = list.contentSize.height - start
            super.init()
            link = CADisplayLink(target: self, selector: #selector(look))
            link?.add(to: .main, forMode: .common)
        }

        @objc private func look() {
            let now = list.contentSize.height - list.contentOffset.y - end
            moved = max(moved, abs(now))
            if way.last != now, way.count < 40 { way.append(now) }
        }
        func close() { link?.invalidate() }
    }

    /// The longest time in milliseconds in which nothing else got its turn, after `change`.
    private static func stall(_ length: Int = 2_000, _ change: () -> Void) async -> Double {
        let start = ContinuousClock.now
        var (last, longest) = (start, Duration.zero)
        change()
        while last - start < .milliseconds(length) {
            await pause(1)
            let now = ContinuousClock.now
            (longest, last) = (max(longest, now - last), now)
        }
        return longest / .milliseconds(1)
    }

    /// Opens the conversation, scrolls up a little, and lets something be said while the list is up and while it is at its end.
    private static func listen(in app: AppModel) async throws {
        app.panel = .conversation
        try await Task.sleep(for: .seconds(1))
        guard let list = longest() else { return print("demo failed: no list to scroll") } // lint: allow read by CI
        func below() -> Int { Int((end(of: list) - list.contentOffset.y).rounded()) }
        func say(_ words: String) async throws {
            Demo.script = [Reply(content: [["type": "text", "text": .string(words)]], text: words, stopReason: "end_turn")]
            try await Demo.play("And now?", in: app)
            await settle()
        }
        let start = below()
        // So many steps and no more: a list that is pulled back does not get there.
        Ruler.isHeld = true
        for _ in 0..<50 {
            list.contentOffset.y -= 8
            await pause(8)
        }
        Ruler.isHeld = false
        await settle()
        let (up, place) = (below(), list.contentOffset.y)
        try await say("It is lighter now.")
        let pulled = Int(list.contentOffset.y - place)
        print("scroll: new words further up: began \(start), went 400 up to \(up), then pulled \(pulled), steady: \(abs(start) <= 2 && abs(up - 400) <= 4 && abs(pulled) <= 2)") // lint: allow read by CI
        await go(list, to: end(of: list), by: 40)
        await settle()
        var rests: [Int] = []
        for words in ["It is a little taller now, and it stands on four feet.", DemoWords.answer(for: "formatting-lists"), "It is done."] {
            try await say(words)
            rests.append(below())
        }
        print("scroll: new words at the end: \(rests) below, steady: \(rests.allSatisfy { abs($0) <= 2 })") // lint: allow read by CI
    }

    private static func measure(_ way: String, _ scroll: () async -> Void) async {
        await settle()
        Ruler.turns = (0, 0)
        Ruler.steps = []
        await scroll()
        await settle()
        let (up, down) = Ruler.turns
        print("scroll steps: \(way): \(Ruler.steps.joined(separator: " "))") // lint: allow read by CI
        // On the way up the first message has none before it, so there that button comes and goes again. Without a step nothing was measured.
        print("scroll: \(way): way up \(up), way down \(down), \(Ruler.steps.count) steps, steady: \(up <= (way == "up" ? 2 : 1) && down <= 1 && Ruler.steps.count > 10)") // lint: allow read by CI
    }

    /// In steps, up to `place` or as far as it goes. `nil` is the start. The list may put its place right on the way, so each step
    /// begins where it stands.
    private static func go(_ list: UIScrollView, to place: CGFloat?, by step: CGFloat) async {
        Ruler.isHeld = true
        defer { Ruler.isHeld = false }
        for _ in 0..<3_000 {
            let (now, first) = (list.contentOffset.y, -list.adjustedContentInset.top)
            let wanted = min(max(place ?? first, first), end(of: list))
            if abs(wanted - now) < 1 { return }
            list.contentOffset.y = now + min(max(wanted - now, -step), step)
            await pause(8)
        }
    }

    private static func end(of list: UIScrollView) -> CGFloat {
        list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height
    }

    /// Until the list has said nothing new for a while. A busy Mac is late to say where it stands.
    private static func settle() async {
        var (known, calm) = (Ruler.steps.count, 0)
        for _ in 0..<50 where calm < 4 {
            await pause(200)
            calm = Ruler.steps.count == known ? calm + 1 : 0
            known = Ruler.steps.count
        }
    }

    private static func pause(_ milliseconds: Int) async { try? await Task.sleep(for: .milliseconds(milliseconds)) }

    /// The conversation is the list with the most in it.
    private static func longest() -> UIScrollView? {
        func lists(in view: UIView) -> [UIScrollView] { [view as? UIScrollView].compactMap(\.self) + view.subviews.flatMap(lists) }
        let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first?.keyWindow
        return window.map(lists)?.filter { $0.contentSize.height > $0.bounds.height }.max { $0.contentSize.height < $1.contentSize.height }
    }
}

/// Answers that come in lumps, as the network brings them, and a look at every picture while they are written: the proofs in
/// `core/proofs/src/pour.rs` are about the numbers, and this is about the screen.
enum DemoStream {
    /// What comes for each request, by the title of the session. The assistant has none.
    private static var coming: [String: [[String]]] = [:]

    /// Sends the next answer in lumps. Returns false when nobody planned one.
    static func linger(to title: String = "", from start: () -> Void = {}, _ write: (String) -> Void) async throws -> Bool {
        guard let lumps = coming[title]?.first else { return false }
        coming[title]?.removeFirst()
        // So long that the line is seen which says what goes on.
        try await Task.sleep(for: .milliseconds(1_200))
        start()
        for (place, lump) in lumps.enumerated() {
            write(lump)
            try await Task.sleep(for: .milliseconds([20, 60, 140, 35, 400, 15, 90][place % 7]))
        }
        return true
    }

    private static func lumps(of words: String) -> [String] {
        var (rest, lumps) = (words[...], [String]())
        while !rest.isEmpty {
            let lump = rest.prefix([3, 11, 27, 5, 46, 8, 19][lumps.count % 7])
            lumps.append(String(lump))
            rest = rest.dropFirst(lump.count)
        }
        return lumps
    }

    static func plan(_ answers: String..., to title: String = "") { coming[title] = answers.map(lumps) }

    // MARK: - The look at it

    private struct Seen {
        var pictures = 0
        /// The most that the bubbles became higher from one picture to the next, and the longest that took.
        var higher = 0.0
        var longest = 0.0
        /// The longest that the app was at work for a picture.
        var work = Duration.zero
        /// How far the end was below what is seen, and by how much the conversation became lower again.
        var below = 0.0
        var lower = 0.0
        /// For how many layouts on end it was that far below.
        var late = 0
        /// Each height the conversation had: when, how far below the end, how high the bubbles and the place they come into
        /// were, and its last parts.
        var way: [String] = []
        var latest = 0
        /// For how many pictures on end the line that says what goes on stood there with the answer.
        var together = 0
        var most = 0
    }
    private static var seen: Seen?
    private static var heights: [ObjectIdentifier: Double] = [:]
    private static var lists: [UUID: CGFloat] = [:]
    private static var drawn = (height: 0.0, slot: 0.0)
    private static weak var app: AppModel?

    /// No more pictures: what is half written stays so, to be photographed.
    private(set) static var isFrozen = false
    private static var freezesAt: Double?

    static func drew(_ picture: RevealPicture, of one: Uncovering, after time: Double, taking work: Duration) {
        let height = picture.bubbles.reduce(0) { $0 + $1.size.height + $1.gap }
        if let freezesAt, height > freezesAt, !picture.isStill { isFrozen = true }
        defer { heights[ObjectIdentifier(one)] = height }
        drawn = (height, picture.slot)
        guard var now = seen else { return }
        now.pictures += 1
        now.higher = max(now.higher, height - (heights[ObjectIdentifier(one)] ?? 0))
        (now.longest, now.work) = (max(now.longest, time), max(now.work, work))
        now.together = !picture.isUncovered && height > 0 && app?.isLineInSight == true ? now.together + 1 : 0
        now.most = max(now.most, now.together)
        seen = now
    }

    /// What a conversation says after each of its layouts.
    static func stood(_ below: CGFloat, height: CGFloat, isFollowed: Bool, in column: UUID, as state: String) {
        defer { lists[column] = height }
        guard var now = seen, isFollowed, !Ruler.covered.contains(column) else { return }
        now.below = max(now.below, below)
        now.late = below > 2 ? now.late + 1 : 0
        now.latest = max(now.latest, now.late)
        if let before = lists[column] {
            now.lower = max(now.lower, before - height)
        }
        if lists[column] != height || below > 2 {
            let parts = (Ruler.parts[column] ?? []).suffix(2).map { "\($0.id.place)" }.joined(separator: "+")
            now.way.append("\(Int(CACurrentMediaTime() * 1_000) % 100_000):\(tenths(height))/\(tenths(below))/\(tenths(drawn.height))/\(tenths(drawn.slot))/\(state)/\(parts)")
        }
        seen = now
    }

    /// Looks at everything that is written during `change`.
    private static func look(_ name: String, in app: AppModel, _ change: () async throws -> Void) async throws {
        (seen, heights, self.app) = (Seen(), [:], app)
        try await change()
        try await Task.sleep(for: .seconds(4))
        guard let its = seen else { return }
        seen = nil
        print("stream way: \(name): \(its.way.prefix(600).joined(separator: " "))") // lint: allow read by CI
        let isSteady = its.pictures > 60 && its.latest <= 1 && its.lower <= 1 && its.most <= 6
        print("stream: \(name): \(its.pictures) pictures, the longest \(Int(its.longest * 1_000)) ms, its work at most \(Int(its.work / .microseconds(1))) µs, higher by \(tenths(its.higher)), below the end \(tenths(its.below)) for \(its.latest), lower by \(tenths(its.lower)), with another line \(its.most), steady: \(isSteady)") // lint: allow read by CI
    }

    private static func tenths(_ length: Double) -> String { String(format: "%.1f", length) }

    /// The assistant says what it does first, uses a tool, and answers. Everything comes in lumps.
    static func run(_ view: String, in app: AppModel) async throws {
        app.showReply()
        let (first, words) = ("First I look at which sliders there are and what each of them moves.", DemoWords.answer(for: "formatting-lists"))
        var look = Demo.call("read_model", [:])
        (look.text, look.content) = (first, [["type": "text", "text": .string(first)]] + look.content)
        Demo.script = [look, Reply(content: [["type": "text", "text": .string(words)]], text: words, stopReason: "end_turn")]
        if view == "streaming-half" {
            (Demo.script, freezesAt) = ([Demo.script[1]], 200)
            plan(words)
            app.agent.send("How do I print it?")
            try await freezes()
        } else {
            plan(first, words)
            try await self.look("the assistant", in: app) { try await Demo.play("How do I print it?", in: app) }
            print("stream: it is a message: \(app.document?.project.chat.last?.text == words)") // lint: allow read by CI
        }
    }

    /// The same in a session.
    static func run(_ session: TeamMember, of team: Team, isHalf: Bool, in app: AppModel) async throws {
        let words = DemoWords.answer(for: "formatting-lists")
        plan(words, to: session.title)
        if isHalf {
            freezesAt = 200
            team.say("How do I print it?", to: session.id)
            try await freezes()
        } else {
            try await look("a session", in: app) {
                team.say("How do I print it?", to: session.id)
                for _ in 0..<600 where session.chat.last?.text != words { try await Task.sleep(for: .milliseconds(50)) }
            }
            print("stream: it is a message: \(session.chat.last?.text == words)") // lint: allow read by CI
        }
    }

    private static func freezes() async throws {
        for _ in 0..<600 where !isFrozen { try await Task.sleep(for: .milliseconds(50)) }
        print("stream: half of it: \(isFrozen)") // lint: allow read by CI
    }
}

private extension RevealPicture {
    /// Nothing fades in at this moment.
    var isStill: Bool { bubbles.allSatisfy(\.edges.isEmpty) }
}
#endif
