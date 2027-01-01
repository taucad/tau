#if DEBUG
import CryptoKit
import Foundation
import RevZeroCore

/// The parts of the catalogue: found by words, set, added, refused, updated and taken back, and drawn for their own pictures.
extension Demo {
    /// What the catalogue shows when it opens, instead of a field that waits for words.
    static var catalogue: (words: String, path: [CataloguePage.Place])?
    /// The page behind the list of what to buy and to make that is open with it.
    static var needed: [NeededPlace] = []

    private static let drilled = "color(\"#2f6fb5\") difference() {\n  translate([-40, -25, 0]) cube([80, 50, 8]);\n  for (x = [-30, 30], y = [-15, 15]) translate([x, y, -1]) cylinder(h=10, d=3.4, $fn=48);\n}"

    /// The first answer to these words, as a tap on its plus adds it.
    private static func add(_ words: String, to document: ModelDocument) async {
        guard let tile = await PartsCatalogue.find(words).first else { return print("parts: nothing is called \(words)") } // lint: allow read by CI
        let problem = await document.add(PartsPick(tile))
        print("parts: \(words): \(tile.title), \(tile.detail), \(problem ?? "there")") // lint: allow read by CI
    }

    static func showParts(_ view: String, in app: AppModel) async throws {
        try await app.create(named: "Plate")
        guard let document = app.document else { return }
        document.write(drilled)
        await document.settled()
        switch view {
        case "catalogue", "catalogue-search":
            let kinds = await PartsCatalogue.kinds(), words = view == "catalogue" ? "" : "M3 screw 12"
            let parts = kinds.flatMap(\.varieties).flatMap(\.parts)
            print("parts: \(parts.count) in \(kinds.count) kinds, without a picture: \(parts.filter { PartsCatalogue.picture(of: $0.part) == nil }.count)") // lint: allow read by CI
            catalogue = (words, [])
            _ = await app.go(to: .parts)
            app.showsCatalogue = true
        case "part-sheet":
            guard let tile = await PartsCatalogue.find("M3 screw 12").first else { throw DemoParts.missing }
            catalogue = ("", [.part(PartsPick(tile))])
            _ = await app.go(to: .parts)
            app.showsCatalogue = true
        case "parts-refused": try await refuse(in: document, app)
        case "parts-newer", "parts-updated", "parts-update-undone": try await update(view, in: document, app)
        default:
            for words in ["M3 screw 12", "M3 washer", "608 bearing"] { await add(words, to: document) }
            _ = await app.go(to: .parts)
            app.showsNeeded = true
            let list = await document.bill(designedFor: app.rule(of: document.about))
            print("parts: needed: \(list?.entries.map { "\($0.count) \($0.package?.designation ?? $0.title)" }.joined(separator: ", ") ?? "nothing")") // lint: allow read by CI
        }
        try await Task.sleep(for: .seconds(2))
    }

    /// A screw that is set to a length nobody makes is not built, and says so. The plate and the washer stay as they are.
    private static func refuse(in document: ModelDocument, _ app: AppModel) async throws {
        await add("M3 washer", to: document)
        await add("M3 screw 12", to: document)
        guard let screw = document.items.first(where: { $0.values.contains { $0.name == "length" } }) else { throw DemoParts.missing }
        await document.change(screw, [.value(value: SceneValue(name: "length", literal: "13"))])
        try await looked(at: document)
        for trouble in document.partsState.troubles { print("parts: \(trouble.name): \(trouble.words.joined(separator: " ")) \(trouble.remedies)") } // lint: allow read by CI
        print("parts: drawn: \(document.scene?.build.instances.count ?? 0)") // lint: allow read by CI
        await document.showAll()
        _ = await app.go(to: .parts)
    }

    /// A washer from before the catalogue was last changed. Its update is offered, taken, and taken back.
    private static func update(_ view: String, in document: ModelDocument, _ app: AppModel) async throws {
        guard let older = older(part: "iso-7089"), let drilled = document.items.first else { throw DemoParts.missing }
        let thing = ScenePlacing.Thing.new(name: "Plain washer", path: partsPlace(part: "rev0/iso-7089"), files: older, traits: [.value(value: SceneValue(name: "thread", literal: "\"M8\""))])
        guard case .done = await document.place(ScenePlacing(thing: thing, beside: drilled.item, side: .right, gap: 20)) else { throw DemoParts.missing }
        await document.showAll()
        try await looked(at: document)
        func says() { print("parts: offered: \(document.partsState.offers.map(\.title)), not built: \(document.partsState.troubles.map(\.words)), updated: \(document.updatedPart ?? "nothing")") } // lint: allow read by CI
        says()
        if view != "parts-newer", let offer = document.partsState.offers.first {
            let problem = await document.update(offer)
            print("parts: update: \(problem ?? "taken")") // lint: allow read by CI
            try await looked(at: document)
            says()
        }
        if view == "parts-update-undone" {
            await document.undo()
            try await looked(at: document)
            says()
        }
        _ = await app.go(to: .parts)
    }

    // MARK: - Parts of another project

    /// The part that is tapped once the other project's parts are there.
    static var tapped: String?

    /// Another project has a foot and a cable clip, which has a washer from before the catalogue was last changed. The plate takes
    /// the foot. The clip does not go with the washer that the plate has.
    static func showTheirs(_ view: String, in app: AppModel) async throws {
        try await app.create(named: "Cable holder")
        guard let other = app.document, let older = older(part: "iso-7089") else { throw DemoParts.missing }
        other.write(drilled)
        await other.settled()
        guard let first = other.items.first else { throw DemoParts.missing }
        let washer = "\n    def Xform \"Washer\" (\n        references = @../../rev0/iso-7089/part.usda@\n    )\n    {\n    }\n"
        let files = own("foot", "Foot", "Keeps a box off the table.", "cylinder(d = 20, h = 6, $fn = 48);\n")
            + own("cable-clip", "Cable clip", "Holds a cable against a wall.", "difference() {\n  cube([24, 12, 8]);\n  translate([12, -1, 8]) rotate([-90, 0, 0]) cylinder(d = 8, h = 14, $fn = 48);\n}\n", inside: washer) + older
        let clip = ScenePlacing.Thing.new(name: "Cable clip", path: partsPlace(part: "own/cable-clip"), files: files, traits: [])
        guard case .done = await other.place(ScenePlacing(thing: clip, beside: first.item, side: .right, gap: 20)) else { throw DemoParts.missing }
        try await looked(at: other)
        let there = other.id

        try await app.create(named: "Plate")
        guard let document = app.document, let project = app.project(there) else { throw DemoParts.missing }
        document.write(drilled)
        await document.settled()
        await add("M3 washer", to: document)
        let theirs = TheirParts(try await app.partsSource(of: project), of: project)
        guard let foot = await document.goods(of: theirs.source)?.parts.first(where: { $0.tile.title == "Foot" }) else { throw DemoParts.missing }
        let problem = await document.add(PartsBringing(source: theirs.source, part: foot.tile.part, isNear: true), named: foot.tile.title)
        print("parts: Foot: \(problem?.words ?? "there")") // lint: allow read by CI
        let goods = await document.goods(of: theirs.source)?.parts ?? []
        print("parts: theirs: \(goods.map { "\($0.tile.title) \($0.goods)" }.joined(separator: ", "))") // lint: allow read by CI
        print("parts: projects: \(await app.projectsWithParts(besides: document.id).map { "\($0.project.name) \($0.parts)" }.joined(separator: ", "))") // lint: allow read by CI
        if view == "parts-clash", let clip = goods.first(where: { $0.tile.title == "Cable clip" }) {
            let clash = await document.add(PartsBringing(source: theirs.source, part: clip.tile.part, isNear: true), named: clip.tile.title)
            print("parts: clash: \(clash?.words ?? "none") \(clash?.ways.map { "[\($0.title), \($0.tap)]" }.joined(separator: " ") ?? "")") // lint: allow read by CI
            tapped = clip.tile.part
        }
        catalogue = ("", view == "parts-projects" ? [.others] : [.others, .other(.project(there))])
        _ = await app.go(to: .parts)
        app.showsCatalogue = true
        try await Task.sleep(for: .seconds(3))
    }

    /// The files of a part that a person has of their own.
    private static func own(_ id: String, _ name: String, _ summary: String, _ model: String, inside: String = "") -> [ProjectFile] {
        let sheet = """
            #usda 1.0
            (
                defaultPrim = "Part"
                metersPerUnit = 0.001
                upAxis = "Z"
            )

            def Xform "Part" (
                kind = "component"
                prepend apiSchemas = ["PhysicsMassAPI"]
            )
            {
                custom string tau:part:name = "\(name)"
                custom string tau:part:summary = "\(summary)"
                custom token tau:part:category = "hardware/feet"
                custom token tau:part:made = "3d-printing"
                float physics:mass = 0.003

                def Xform "Body" (
                    payload = @./model.scad@
                )
                {
                }
            \(inside)}

            """
        return [("part.usda", sheet), ("model.scad", model)].map { ProjectFile(path: "parts/own/\(id)/\($0)", bytes: Data($1.utf8)) }
    }

    /// The state of the parts is read once the model is built.
    private static func looked(at document: ModelDocument) async throws {
        await document.settled()
        try await Task.sleep(for: .seconds(1))
    }

    /// A copy whose words were others, with the line that the list of a project had for it.
    private static func older(part id: String) -> [ProjectFile]? {
        guard let folder = PartsCatalogue.shelf?.folder else { return nil }
        let place = URL(filePath: folder).appending(path: id)
        guard let sheet = try? String(contentsOf: place.appending(path: "part.usda"), encoding: .utf8), let model = try? Data(contentsOf: place.appending(path: "model.ts")) else { return nil }
        func hash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
        let files = ["model.ts": model, "part.usda": Data(sheet.replacing("Flat washer", with: "Washer").utf8)]
        let hashes = files.mapValues(hash)
        let listing = hashes.sorted { $0.key < $1.key }.map { "\($0.value)  \($0.key)\n" }.joined()
        let named = hashes.sorted { $0.key < $1.key }.map { "\"\($0.key)\": \"\($0.value)\"" }.joined(separator: ", ")
        let lock = "{\"schema\": 1, \"libraries\": {\"rev0\": {\"from\": \"app\"}}, \"parts\": {\"rev0/\(id)\": {\"pin\": \"sha256:\(hash(Data(listing.utf8)))\", \"at\": 0, \"files\": {\(named)}, \"needs\": {}}}}\n"
        return files.map { ProjectFile(path: "parts/rev0/\(id)/\($0.key)", bytes: $0.value) } + [ProjectFile(path: "parts/lock.json", bytes: Data(lock.utf8))]
    }

    /// A model in timber: the coop by itself, and the list of what to buy and what to saw for it.
    static func showWood(_ view: String, in app: AppModel) async throws {
        guard let example = Example.with(id: "chicken-coop") else { return }
        try await app.open(example)
        guard let document = app.document else { return }
        await document.settled()
        func list() async -> BomList? { await document.bill(designedFor: app.rule(of: document.about)) }
        func say(_ list: BomList?) {
            let (entries, stock) = (list?.entries ?? [], list?.stock.filter(\.isTimber) ?? [])
            print("wood: \(entries.filter { $0.way == .woodworking }.count) kinds of piece, buy \(stock.map { "\($0.count ?? 0) \($0.title) \($0.amount)" }.joined(separator: ", ")), not sold: \(entries.filter { $0.trouble != nil }.map(\.title))") // lint: allow read by CI
            print("wood: fittings \(entries.filter { $0.line == .buy }.map { "\($0.count) \($0.title)" }.joined(separator: ", "))") // lint: allow read by CI
        }
        say(await list())
        if view != "wood" {
            _ = await app.go(to: .parts)
            if view != "wood-needed" { try await shareOut(view, document, app, list) }
            app.showsNeeded = true
        }
        try await Task.sleep(for: .seconds(2))
    }

    /// The same shared out: what is sawn goes to a saw, the rafters to a friend, and glue is bought too. One thing is said of a part that the
    /// coop does not have.
    private static func shareOut(_ view: String, _ document: ModelDocument, _ app: AppModel, _ list: () async -> BomList?) async throws {
        func fact(_ about: String, _ words: KeyValuePairs<String, String>) -> [BomEdit] { words.map { BomEdit(of: .fact(about: about), word: $0.key, value: $0.value) } }
        var edits = fact("target:Shed saw", ["kind": "machine", "woodworking": "yes"])
        edits += fact("target:Hardware shop", ["kind": "supplier", "bought": "yes"])
        edits += fact("target:Ana", ["kind": "supplier", "woodworking": "yes"])
        edits += fact("way:woodworking", ["to": "Shed saw"])
        edits += fact("way:bought", ["to": "Hardware shop"])
        edits += fact("extra:Wood glue", ["count": "1", "unit": "bottle", "to": "Hardware shop"])
        edits += fact("piece:/Old ramp", ["to": "Ana"])
        for (word, value) in [("to", "Ana"), ("note", "Cut the notches too")] { edits.append(BomEdit(of: .pieces(names: ["Rafter"]), word: word, value: value)) }
        if let problem = await app.say(edits, in: document) { print("wood: not said: \(problem)") } // lint: allow read by CI
        let now = await list()
        print("wood: makers \(now?.makers.map { "\($0.name) \($0.pieces)" }.joined(separator: ", ") ?? "none"), about nothing: \(now?.unused.map(\.title) ?? [])") // lint: allow read by CI
        print("wood: undo \(document.canUndo)") // lint: allow read by CI
        needed = switch view {
        case "wood-part": now?.entries.first { $0.to == "Ana" }.map { [.part($0.pieces)] } ?? []
        case "wood-makers": [.makers]
        case "wood-maker": [.makers, .maker("target:Shed saw")]
        default: []
        }
    }

    /// Every part by itself, for the catalogue: each is added as a person adds it, and drawn as the examples are. The pictures
    /// belong in `content/parts-pictures`.
    static func drawParts(in app: AppModel) async throws {
        var broken: [String] = []
        let tiles = await PartsCatalogue.kinds().flatMap(\.varieties).flatMap(\.parts)
        for tile in tiles {
            let id = tile.part.split(separator: "/").last.map(String.init) ?? tile.part
            try await app.create(named: tile.title)
            guard let document = app.document else { continue }
            document.write("cube(1);")
            await document.settled()
            let problem = await document.add(PartsPick(tile))
            // The part is all there is once what it was put beside is gone.
            if problem == nil, let first = document.items.first { await document.change(first, [.there(is: false)]) }
            await document.settled()
            if problem == nil, let scene = document.scene, let picture = await app.renderer?.thumbnail(of: scene, size: 384) {
                try picture.write(to: .documentsDirectory.appending(path: "part-\(id).png"))
            } else {
                broken.append(id)
            }
            print("part: \(id) \(Int(document.scene?.build.milliseconds ?? 0)) ms, \(Int(Stress.megabytes())) MB, \(problem ?? "drawn")") // lint: allow read by CI
            await app.close()
        }
        print("demo \(broken.isEmpty && !tiles.isEmpty ? "ready" : "failed"): part-pictures \(tiles.count), broken: \(broken.joined(separator: ", "))") // lint: allow read by CI
    }

    private enum DemoParts: Error { case missing }
}
#endif
