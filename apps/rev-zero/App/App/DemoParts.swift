#if DEBUG
import CryptoKit
import Foundation
import RevZeroCore

/// The parts of the catalogue: found by words, set, added, refused, updated and taken back, and drawn for their own pictures.
extension Demo {
    /// What the catalogue shows when it opens, instead of a field that waits for words.
    static var catalogue: (words: String, path: [CataloguePage.Place])?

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
            let needed = await document.needed(for: app.ways(in: document.about))
            print("parts: needed: \(needed?.parts.map { "\($0.count) \($0.package?.designation ?? $0.title)" }.joined(separator: ", ") ?? "nothing")") // lint: allow read by CI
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
        print("parts: drawn: \(document.scene?.build.parts.count ?? 0)") // lint: allow read by CI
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
        let lock = "{\"schema\": 1, \"libraries\": {}, \"parts\": {\"rev0/\(id)\": {\"pin\": \"sha256:\(hash(Data(listing.utf8)))\", \"at\": 0, \"files\": {\(named)}, \"needs\": {}}}}\n"
        return files.map { ProjectFile(path: "parts/rev0/\(id)/\($0.key)", bytes: $0.value) } + [ProjectFile(path: "parts/lock.json", bytes: Data(lock.utf8))]
    }

    /// A model in timber: the coop by itself, and the list of what to buy and what to saw for it.
    static func showWood(_ view: String, in app: AppModel) async throws {
        guard let example = Example.with(id: "chicken-coop") else { return }
        try await app.open(example)
        guard let document = app.document else { return }
        await document.settled()
        let ways = app.ways(in: document.about)
        let timber = await document.timber(for: ways), needed = await document.needed(for: ways)
        print("wood: \(timber?.pieces.count ?? 0) kinds of piece, buy \(timber?.bought.map { "\($0.count) \($0.what) \($0.size)" }.joined(separator: ", ") ?? "nothing"), not sold: \(timber?.odd.map(\.name) ?? [])") // lint: allow read by CI
        print("wood: fittings \(needed?.parts.filter { $0.made == .bought }.map { "\($0.count) \($0.title)" }.joined(separator: ", ") ?? "none")") // lint: allow read by CI
        if view == "wood-needed" {
            _ = await app.go(to: .parts)
            app.showsNeeded = true
        }
        try await Task.sleep(for: .seconds(2))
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
