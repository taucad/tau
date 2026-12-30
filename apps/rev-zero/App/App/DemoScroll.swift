#if DEBUG
import SwiftUI

/// Only while the freeze is looked for: says on a signal which calls the main thread is in.
private nonisolated func sayCalls(_: Int32) {
    withUnsafeTemporaryAllocation(of: UnsafeMutableRawPointer?.self, capacity: 700) { frames in
        guard let first = frames.baseAddress else { return }
        frames.initialize(repeating: nil)
        let count = backtrace(first, 700)
        write(2, "== calls\n", 9)
        backtrace_symbols_fd(first, count, 2)
    }
}

enum DemoCalls {
    static func listen() { _ = signal(SIGUSR1, sayCalls) }
}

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

    /// Makes the conversation wider and narrower many times, as the sidebar and a thread beside it do, and opens and closes a
    /// thread meanwhile. A list that is laid out again and again without an end stops all of it, and says so by never being ready.
    static func resize(in app: AppModel, open: () -> Void) async {
        guard let window = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first?.keyWindow else { return print("demo failed: no window") } // lint: allow read by CI
        let whole = window.bounds
        app.panel = .conversation
        await pause(1_000)
        for turn in 0..<90 {
            // Every width in turn, in steps that share no measure with each other.
            let width = 320 + CGFloat((turn * 97) % Int(max(whole.width - 320, 90)))
            UIView.animate(withDuration: 0.25) {
                window.bounds.size.width = width
                window.layoutIfNeeded()
            }
            if turn % 6 == 2 { open() }
            if turn % 6 == 5 {
                app.showSessions()
                app.panel = nil
            }
            if turn % 6 == 0 { app.showReply() }
            await pause(turn.isMultiple(of: 3) ? 120 : 330)
            print("resized: \(turn) to \(Int(width))") // lint: allow read by CI
        }
        window.bounds = whole
        await pause(500)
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
            for _ in 0..<30 { scrolled = max(scrolled, await stall(30) { list.contentOffset.y -= 40 }) }
            print("long: \(turns) turns, \(Int(list.contentSize.height)) high: opened \(Int(opened)) ms, a word \(Int(said)) ms, a step \(Int(scrolled)) ms") // lint: allow read by CI
        }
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

    /// Opens and closes a thread beside the conversation, over and over, and now and then leaves the project and comes back.
    static func change(in app: AppModel, open: () -> Void) async {
        let start = ContinuousClock.now
        var turn = 0
        while ContinuousClock.now - start < .seconds(150) {
            turn += 1
            if turn % 12 == 0, let document = app.agent.document {
                app.panel = nil
                await app.agent.leave()
                await app.agent.meet(document)
            }
            if turn.isMultiple(of: 3) { app.showReply() } else { app.panel = .conversation }
            // Every pause up to half a second, so that each comes at another moment of what moves.
            await pause((turn * 37) % 230)
            open()
            await pause((turn * 53) % 510)
            app.closeSessions()
            if turn.isMultiple(of: 2) { app.panel = nil }
            await pause((turn * 71) % 310)
            print("changed: \(turn)") // lint: allow read by CI
        }
        app.panel = .conversation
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
#endif
