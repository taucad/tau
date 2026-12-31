#if DEBUG
import RevZeroCore
import UIKit
import simd

/// Trials for CI to photograph. `--demo trial`, `trial-touched`, `trial-pulled`, `trial-tendons`, `trial-tendon-pulled`, `trial-soft`, `trial-stopped`, `trial-still` and `trial-asked` run them.
enum DemoTrial {
    static func run(_ view: String, in app: AppModel) async throws {
        if view == "trial-asked" { return try await ask(in: app) }
        // The arm stays as somebody leaves it, and the lid of the box falls shut.
        let shown = ["trial-stopped": "keepsake-box", "trial-tendons": "elbow", "trial-tendon-pulled": "hand", "trial-soft": "pressed-sponge", "trial-still": "phone-stand"][view] ?? "robot-arm"
        guard let example = Example.with(id: shown) else { return }
        try await app.open(example)
        await app.document?.settled()
        _ = await app.go(to: .model)
        // The view appears first and finds its size.
        try await Task.sleep(for: .seconds(1))
        guard let document = app.document, let canvas = canvas() else { throw AppError.noExample }
        let desk = document.trial
        switch view {
        // Where physics is turned on.
        case "trial-menu":
            try await DemoHold.run(on: "title")
        case "trial-touched":
            // What can be pulled answers a finger before that has moved.
            desk.start()
            try await reaches(.resting, desk)
            guard let start = canvas.hand.places().first else { throw AppError.noExample }
            canvas.landed(at: start)
            print("trial: it answers as the finger lands: \(touchMarks(touch: desk.touch).mark == .answer), and nothing is held yet: \(!desk.state.isHeld)") // lint: allow read by CI
            try await Task.sleep(for: .milliseconds(400))
            print("trial: after a rest it is held: \(desk.state.isHeld)") // lint: allow read by CI
        case "trial-pulled":
            desk.start()
            try await reaches(.running, desk)
            try await Task.sleep(for: .milliseconds(600))
            // By the forearm, whose joint has a long way to go.
            let forearm = canvas.hand.places(of: "Forearm")
            guard !forearm.isEmpty else { throw AppError.noExample }
            let start = forearm[forearm.count / 2]
            canvas.landed(at: start)
            for step in 0..<12 {
                canvas.hand.moved(to: CGPoint(x: start.x + CGFloat(step) * 3, y: start.y - CGFloat(step) * 4), at: CACurrentMediaTime())
                try await Task.sleep(for: .milliseconds(16))
            }
            try await until { desk.grip?.force != nil }
            // The arm comes after the finger.
            try await Task.sleep(for: .seconds(1))
            print("trial: \(desk.state.isHeld ? "a finger holds a part" : "nothing is held")") // lint: allow read by CI
            print("trial: how far its joint goes is known: \(desk.way != nil), and drawn: \(canvas.hand.marks()?.strokes.isEmpty == false)") // lint: allow read by CI
        case "trial-tendons":
            desk.start()
            // The muscles that hold no pull lift the forearm a little by themselves.
            try await reaches(.resting, desk)
            print("trial: \(canvas.bent) parts are bent") // lint: allow read by CI
        case "trial-soft":
            desk.start()
            // The plate sinks into the sponge.
            try await reaches(.resting, desk)
            print("trial: \(canvas.bent) soft parts are bent") // lint: allow read by CI
        case "trial-tendon-pulled":
            // A tendon on the palm's side, and its finger bends.
            desk.start()
            try await reaches(.resting, desk)
            guard let start = canvas.hand.places(of: "deep_flexor").first else { throw AppError.noExample }
            canvas.landed(at: start)
            for step in 0..<12 {
                canvas.hand.moved(to: CGPoint(x: start.x + CGFloat(step), y: start.y + CGFloat(step) * 3), at: CACurrentMediaTime())
                try await Task.sleep(for: .milliseconds(16))
            }
            try await until { (desk.grip?.force ?? 0) > 1 }
            // The finger comes after the tendon.
            try await Task.sleep(for: .seconds(1))
            print("trial: a finger pulls a tendon") // lint: allow read by CI
        case "trial-still":
            // The phone stands in a hollow of its stand. It stays there, and that is said.
            desk.start()
            try await reaches(.resting, desk)
            print("trial: it says that nothing falls: \(desk.hint == .nothingFalls)") // lint: allow read by CI
        case "trial-stopped":
            desk.start()
            try await reaches(.resting, desk)
            desk.stop()
            try await until { !canvas.isTried && !canvas.isGliding }
            print("trial: it came to rest, and after Stop every part is back") // lint: allow read by CI
            desk.start()
            try await reaches(.running, desk)
            let run = desk.state.run
            _ = document.set(["Opening.position": "-60"])
            await document.settled()
            try await reaches(.running, desk)
            if desk.state.run != run { print("trial: after a change it starts again") } // lint: allow read by CI
            try await reaches(.resting, desk)
            let before = document.project.overrides
            desk.keep()
            try await reaches(.off, desk)
            let isKept = document.project.overrides != before
            await document.undo()
            await document.settled()
            print("trial: kept as one step: \(isKept), one undo: \(document.project.overrides == before)") // lint: allow read by CI
            try await repeats(desk)
        default:
            app.perform(.gravity)
            try await reaches(.running, desk)
            print("trial: turned on from a menu") // lint: allow read by CI
        }
        print("demo ready: \(view)") // lint: allow read by CI
    }

    /// A stand that leans back, on a foot as deep as is said.
    private static func stand(depth: Int) -> String {
        "color(\"#2f6fb5\") {\n  translate([-40, -40, 0]) cube([80, \(depth), 6]);\n  translate([-40, -40, 0]) cube([80, 6, 16]);\n  translate([0, -16, 6]) rotate([-20, 0, 0]) translate([-40, 0, -4]) cube([80, 6, 90]);\n}"
    }

    /// What the assistant does with a stand for a phone: the first one falls over, and the longer one holds it.
    private static func ask(in app: AppModel) async throws {
        try await app.create(named: "Phone stand")
        guard let document = app.document else { return }
        document.write(stand(depth: 34))
        await document.settled()
        _ = await app.go(to: .model)
        var work = TurnWork(base: document.revision)
        let phone: JSONValue = ["real_thing": "phone-6-1", "turned": [70, 0, 0], "at": [0, -23, 7]]
        func call(_ what: String, _ input: JSONValue, tool: AgentTool = .tryModel) async throws {
            let result = await app.run(ToolCall(id: "demo", name: tool.rawValue, input: input), work: &work, in: app.agent)
            for (number, line) in result.text.split(separator: "\n").enumerated() {
                print(number == 0 ? "asked: \(what): \(result.failed ? "failed, " : "")\(line)" : "asked:   \(line)") // lint: allow read by CI
            }
            try result.image?.write(to: .documentsDirectory.appending(path: "asked-\(what.replacing(" ", with: "-")).jpg"))
        }
        let revision = document.revision
        try await call("short", ["kind": "stand", "with": [phone], "expecting": "The phone stays on it."])
        print("asked: nothing changed: \(document.revision == revision && document.items.count == 1 && !document.trial.isOn)") // lint: allow read by CI
        document.write(stand(depth: 90))
        await document.settled()
        try await call("longer", ["kind": "stand", "with": [phone], "expecting": "The phone stays on it."])
        try await call("leaning", ["kind": "tilt", "towards": "front", "with": [phone], "expecting": "It holds to 15°."])
        try await call("pulled", ["kind": "pull", "part": "Phone, 6.1 inch", "towards": "up", "most": 5, "with": [phone], "expecting": "It comes off at the phone's weight."])
        try await call("a wrong name", ["kind": "pull", "part": "Lid", "expecting": ""])
        // The tendons in the picture go where the forearm went.
        guard let elbow = Example.with(id: "elbow") else { throw AppError.noExample }
        try await app.open(elbow)
        await app.document?.settled()
        _ = await app.go(to: .model)
        work = TurnWork(base: app.document?.revision ?? 0)
        try await call("tendons", ["kind": "stand", "expecting": "The forearm stays."])
        // The same as with a finger, and in sight of the person.
        try await call("shown", ["view": "model", "pull": ["part": "Brachialis", "newtons": 20]], tool: .show)
        print("asked: after the pull nothing is held: \(app.document?.trial.state.isHeld == false), and physics is on: \(app.document?.trial.isOn == true)") // lint: allow read by CI
        // A soft part has a finer mesh in the picture than in the drawing.
        guard let sponge = Example.with(id: "pressed-sponge") else { throw AppError.noExample }
        try await app.open(sponge)
        await app.document?.settled()
        _ = await app.go(to: .model)
        work = TurnWork(base: app.document?.revision ?? 0)
        try await call("soft", ["kind": "stand", "expecting": "The plate sinks into the sponge."])
        try await Task.sleep(for: .seconds(1))
        print("demo ready: trial-asked") // lint: allow read by CI
    }

    /// A phone over its stand, on the simulator's table. It falls onto the stand, and a finger lifts it off again.
    static func inRoom(_ view: String, in app: AppModel) async throws {
        if view == "room-tried-tendons" { return try await tendonsInRoom(app) }
        try await app.create(named: "Phone stand")
        guard let document = app.document, let phone = RealThing.with(id: "phone-6-1") else { return }
        document.write(stand(depth: 90))
        await document.settled()
        _ = await document.add(phone)
        await document.settled()
        guard let item = document.items.last, document.items.count == 2 else { throw AppError.noExample }
        // Leaning back by 20°, 13 mm over the foot.
        let (along, up) = (cos(70 * Double.pi / 180), sin(70 * Double.pi / 180))
        _ = await document.change(item, [.place(rows: [1, 0, 0, 0, 0, along, -up, 10.6, 0, up, along, 87.6])])
        await document.settled()
        guard try await Demo.enterRoom(in: app), let visit = RoomVisit.newest else { return }
        let desk = document.trial, room = visit.room
        try await until { room.isPlaced && !visit.needsViewer }
        // It is on its way down to the table.
        try await Task.sleep(for: .seconds(1))
        func height() -> Float { room.trial.places?.last.map { ($0 * SIMD4(0, 0, 0, 1)).z } ?? 0 }
        desk.start()
        try await reaches(.running, desk)
        try await until { room.trial.isOn }
        let before = height()
        try await reaches(.resting, desk)
        let after = height()
        print("room-tried: the phone came down by \(Int((before - after).rounded())) mm and rests on its stand: \((5...25).contains(before - after))") // lint: allow read by CI
        if view == "room-tried-pulled" {
            guard let start = room.hand.places().first else { throw AppError.noExample }
            let foot = room.foot
            room.hand.landed(at: start)
            for step in 0..<20 {
                room.hand.moved(to: CGPoint(x: start.x, y: start.y - CGFloat(step) * 4), at: CACurrentMediaTime())
                try await Task.sleep(for: .milliseconds(16))
            }
            try await until { desk.grip?.force != nil }
            try await Task.sleep(for: .seconds(1))
            print("room-tried: a finger lifts it: \(desk.state.isHeld && height() > after + 5), and the model stands where it stood: \(room.foot == foot)") // lint: allow read by CI
        } else {
            // Light and shadow follow what came to rest.
            try await Task.sleep(for: .seconds(1))
        }
        print("demo ready: \(view)") // lint: allow read by CI
    }

    /// The muscles bend with the arm on the table too, and Stop has them straight again.
    private static func tendonsInRoom(_ app: AppModel) async throws {
        guard let example = Example.with(id: "elbow") else { return }
        try await app.open(example)
        await app.document?.settled()
        guard try await Demo.enterRoom(in: app), let document = app.document, let visit = RoomVisit.newest else { return }
        let desk = document.trial, room = visit.room
        try await until { room.isPlaced && !visit.needsViewer }
        try await Task.sleep(for: .seconds(1))
        desk.start()
        try await reaches(.resting, desk)
        print("room-tried: \(room.trial.bent.count) parts are bent") // lint: allow read by CI
        desk.stop()
        try await until { !room.trial.isOn && !room.moment.isMoving }
        print("room-tried: after Stop none is") // lint: allow read by CI
        desk.start()
        try await reaches(.resting, desk)
        // Light and shadow follow what came to rest.
        try await Task.sleep(for: .seconds(1))
        print("demo ready: room-tried-tendons") // lint: allow read by CI
    }

    /// The first trials fill what is kept anyway, such as the buffers of the picture.
    private static func repeats(_ desk: TrialDesk) async throws {
        var after: [(heap: Double, all: Double)] = []
        for _ in 0..<16 {
            desk.start()
            try await reaches(.running, desk)
            try await Task.sleep(for: .milliseconds(300))
            desk.stop()
            try await Task.sleep(for: .milliseconds(400))
            after.append(Footprint.held())
        }
        print("trial: 16 trials, \(Footprint.isFlat(after))") // lint: allow read by CI
        print("trial: MB after each: \(after.map { Int($0.all.rounded()) })") // lint: allow read by CI
    }

    private static func reaches(_ stage: TrialStage, _ desk: TrialDesk) async throws {
        try await until { desk.stage == stage }
    }

    /// A simulator without a graphics chip is slow, and a trial then runs slower than life.
    static func until(_ isSo: () -> Bool) async throws {
        for _ in 0..<1_200 where !isSo() { try await Task.sleep(for: .milliseconds(50)) }
        if !isSo() { throw AppError.noExample }
    }

    static func canvas() -> ModelCanvas? {
        func canvas(in view: UIView) -> ModelCanvas? { view as? ModelCanvas ?? view.subviews.lazy.compactMap { canvas(in: $0) }.first }
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        return scene?.keyWindow.flatMap { canvas(in: $0) }
    }
}
#endif
