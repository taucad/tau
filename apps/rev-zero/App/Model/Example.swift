import Foundation
import RevZeroCore

/// A finished model that comes with the app, in `content/examples`.
nonisolated struct Example: Identifiable, Hashable, Sendable {
    /// The name of its folder.
    let id: String
    let name: String
    let symbol: String
    /// What it shows, in a few words.
    let detail: String
    /// What somebody would call it who does not know its name. The decision model reads it (`ExampleOffer`). An experiment
    /// has none: nobody asks for a ball at a pane of glass, and it is not offered (D340).
    let meaning: String?
    let entry: String

    init(_ id: String, _ name: String, _ symbol: String, _ detail: String, is meaning: String? = nil, entry: String) {
        self.id = id
        self.name = name
        self.symbol = symbol
        self.detail = detail
        self.meaning = meaning
        self.entry = entry
    }

    var folder: URL? { Bundle.main.url(forResource: id, withExtension: nil, subdirectory: "examples") }
    /// Drawn by the app itself, from the side that the viewer begins with. A copy of the example has it from the start.
    var picture: URL? { folder?.appending(path: "thumbnail.png") }

    struct Group: Identifiable, Sendable {
        let name: String
        let detail: String
        let examples: [Example]
        var id: String { name }
    }

    static let all = groups.flatMap(\.examples)
    static func with(id: String) -> Example? { all.first { $0.id == id } }

    /// First those that mix ways of modelling, then each way on its own.
    static let groups = [
        Group(name: "Everything together", detail: "Each puts parts from different kinds of model into one object.", examples: [
            Example("lantern", "Lantern", "lightbulb", "All four kinds in one, with a sleeve that slides", is: "a lamp to carry", entry: "lantern.usda"),
            Example("sensor-case", "Sensor in a case", "sensor", "A circuit board in an exact case, under a lid", is: "a case for an electronic sensor", entry: "sensor-case.usda"),
            Example("gearbox", "Gearbox", "gearshape.2", "An exact housing around two gears that turn", is: "gears in a housing", entry: "gearbox.usda"),
            Example("heat-exchanger", "Heat exchanger", "thermometer.variable", "An exact housing around a folded core", is: "a cooler for liquids", entry: "heat-exchanger.usda"),
            Example("light-bracket", "Light bracket", "books.vertical", "An exact frame filled with a lattice", is: "a light, strong shelf bracket", entry: "light-bracket.usda"),
            Example("desk-lamp", "Desk lamp", "lamp.desk", "A turned stand and a shade that tilts", is: "a lamp for a desk", entry: "desk-lamp.usda"),
        ]),
        Group(name: "Exact shapes", detail: "True curves, fillets and bevels. They can be shared as STEP.", examples: [
            Example("dive-light", "Dive light", "flashlight.on.fill", "Machined, sealed and screwed, like a real one", is: "a torch to use under water", entry: "main.ts"),
            Example("control-box", "Control box", "powerplug", "Bent sheet metal, with its flat pattern", is: "a metal case for electronics", entry: "main.ts"),
            Example("bike-stem", "Bike stem", "bicycle", "Milled from two blocks of aluminium", is: "the part that holds a bicycle's handlebar", entry: "main.ts"),
            Example("keycaps", "Moon keycap", "moon", "Fine detail for a resin printer", is: "a key for a mechanical keyboard", entry: "main.ts"),
            Example("bearing-block", "Bearing block", "circle.circle", "Fillets, bevels and sunk holes", is: "a pillow block that holds a bearing", entry: "main.ts"),
            Example("duct", "Duct", "wind", "A loft from a rectangle to a circle, with an even wall", is: "an adapter from a square duct to a round pipe", entry: "main.ts"),
            Example("grab-handle", "Grab handle", "hand.raised", "A bar swept along a bent path", is: "a handle to hold on to", entry: "main.ts"),
            Example("bottle", "Bottle", "waterbottle", "A hollow body with a threaded neck", is: "a bottle with a screw top", entry: "main.ts"),
            Example("twisted-vase", "Twisted vase", "camera.macro", "Twist and an S-shaped profile", is: "a vase for flowers", entry: "main.ts"),
            Example("storage-box", "Storage box", "tray", "Stacks on a standard grid", is: "a stacking bin, as in Gridfinity", entry: "main.ts"),
            Example("helical-gear", "Helical gear", "gearshape", "Curved teeth with bevelled ends", is: "a gear with slanted teeth", entry: "main.ts"),
            Example("copper-lamp", "Copper lamp", "light.recessed", "Eight thin turned parts", is: "a hanging lamp of copper", entry: "main.ts"),
            Example("bench-vise", "Bench vise", "wrench.and.screwdriver", "Many parts and a real thread", is: "a vice for a workbench", entry: "main.ts"),
            Example("v8-engine", "V8 engine", "engine.combustion", "The heaviest one. Give it a while", is: "a car engine", entry: "main.ts"),
        ]),
        Group(name: "From the shop", detail: "Timber, sheets and fittings in the sizes that shops sell.", examples: [
            Example("chicken-coop", "Chicken coop", "bird", "Its cut list says what to buy", is: "a house and a run for a few hens", entry: "chicken-coop.usda"),
        ]),
        Group(name: "Plain solids", detail: "Built from simple shapes, joined and cut.", examples: [
            Example("gears-and-screws", "Gears and screws", "gearshape.2", "Made with a library of standard parts", is: "standard gears and screws", entry: "main.scad"),
            Example("fluted-vase", "Fluted vase", "camera.macro", "One seamless surface", is: "a vase with grooves", entry: "main.scad"),
            Example("dollhouse", "Dollhouse", "house", "Many small parts from several files", is: "a house for dolls", entry: "main.scad"),
            Example("quadcopter", "Quadcopter", "airplane", "More than thirty kinds of part", is: "a drone", entry: "main.scad"),
            Example("chess-set", "Chess set", "crown", "Thirty-two pieces and a board", is: "a board with chess pieces", entry: "main.scad"),
        ]),
        Group(name: "Lattices", detail: "Grown from a formula, one small cell at a time.", examples: [
            Example("gyroid-ball", "Gyroid ball", "circle.grid.cross", "One folded wall, cut to a ball", is: "a ball of gyroid", entry: "main.field"),
            Example("lattice-tube", "Lattice tube", "cylinder", "A net of struts between two rims", is: "a tube of struts", entry: "main.field"),
            Example("wave-shade", "Wave shade", "lamp.ceiling", "A waving wall with openings", is: "a lampshade with waves", entry: "main.field"),
        ]),
        Group(name: "Circuit boards", detail: "Finished boards, as their own editor saved them.", examples: [
            Example("led-board", "LED board", "cpu", "Parts on one side", is: "a circuit board with lights", entry: "main.circuit.json"),
            Example("two-sided-board", "Two-sided board", "memorychip", "Parts on both sides", is: "a circuit board with parts on both sides", entry: "main.circuit.json"),
            Example("lamp-timer", "Lamp that waits", "timer", "How long after the switch it lights", is: "a circuit board with a lamp that comes on late", entry: "main.circuit.json"),
            Example("ringing-coil", "Ringing coil", "waveform.path", "How 5 V become more than 9", is: "a circuit board with a coil and a capacitor", entry: "main.circuit.json"),
            Example("charger", "Charger", "battery.100percent.bolt", "How full it is after three seconds", is: "a circuit board that fills a capacitor", entry: "main.circuit.json"),
            Example("night-light", "Night light", "lightbulb", "One half of each swing gets through", is: "a circuit board with a small lamp for a transformer", entry: "main.circuit.json"),
        ]),
        Group(name: "Put to the test", detail: "Each brings a question with it, in its folder of studies.", examples: [
            Example("heat-sink", "Heat sink", "fan", "Fins that keep a chip cool", is: "cooling fins for a computer chip", entry: "heat-sink.usda"),
            Example("tea-mug", "Glass of tea", "cup.and.saucer", "When it has cooled enough to drink", is: "a glass mug with hot tea", entry: "tea-mug.usda"),
            Example("stove-shield", "Stove shield", "flame", "A sheet that keeps heat from a wooden wall", is: "a heat shield behind a stove", entry: "stove-shield.usda"),
            Example("toy-boat", "Toy boat", "sailboat", "How it lies in water, and how far it can heel", is: "a wooden toy boat", entry: "toy-boat.usda"),
            Example("door-sign", "Door sign", "signpost.right", "How far a flat print warps as it cools", is: "a printed sign for a door", entry: "main.scad"),
            Example("ice-tray", "Ice tray", "snowflake", "Whether the water has frozen through", is: "a tray for ice cubes", entry: "ice-tray.usda"),
            Example("bus-bar", "Bus bar", "bolt", "What 400 A cost on their way through copper", is: "a copper bar for a strong current", entry: "bus-bar.usda"),
            Example("touch-pad", "Touch pad", "hand.tap", "How much charge the key holds before a finger comes near", is: "a touch key on a small circuit board", entry: "touch-pad.usda"),
            Example("magnetic-catch", "Magnetic catch", "door.left.hand.closed", "How hard a magnet holds a door shut", is: "a magnetic catch for a cupboard door", entry: "magnetic-catch.usda"),
            Example("plant-pot", "Plant pot", "drop", "Whether water seeps through as fast as it is poured", is: "a pot for a cactus", entry: "plant-pot.usda"),
            Example("pot-lid", "Pot lid", "frying.pan", "Whether glass bears that its middle is hot and its rim is not", is: "a glass lid on a pot", entry: "pot-lid.usda"),
            Example("whirl-in-a-box", "Whirl in a box", "tornado", "How soon stirred oil comes to rest, and where its energy goes", is: "a clear box full of oil", entry: "whirl-in-a-box.usda"),
            Example("wall-bracket", "Steel bracket", "books.vertical", "A full shelf, and somebody who leans on it", is: "a bracket that holds a shelf on a wall", entry: "wall-bracket.usda"),
            Example("wall-hook", "Wall hook", "hanger", "How many heavy coats it takes", is: "a coat hook for a wall", entry: "wall-hook.usda"),
            Example("chocolate-bar", "Chocolate bar", "square.grid.2x2", "Where it snaps, and how hard to press", is: "a bar of chocolate", entry: "chocolate-bar.usda"),
            Example("snap-clip", "Snap clip", "paperclip", "How often it can be pressed open", is: "a clip that holds a battery door shut", entry: "snap-clip.usda"),
            Example("gas-bottle", "Gas bottle", "cylinder.fill", "What 100 bar do to its wall", is: "a small steel bottle for gas", entry: "gas-bottle.usda"),
            Example("flywheel", "Flywheel", "circle.circle", "Whether it stays whole at 12,000 turns a minute", is: "a heavy wheel on a shaft", entry: "flywheel.usda"),
            Example("torsion-bar", "Torsion bar", "rotate.3d", "How far a lever twists a round bar, and what it takes", is: "a torsion spring made of a straight bar", entry: "torsion-bar.usda"),
            Example("sliding-block", "Block in a smooth corner", "square.stack.3d.down.right", "It shortens evenly, and bulges where nothing is in its way", entry: "sliding-block.usda"),
            Example("light-hook", "Light hook", "leaf", "Which of a block is needed to carry 5 kg", is: "a printed hook that is as light as it can be", entry: "main.scad"),
            Example("soap-film", "Soap film", "bubbles.and.sparkles", "How far a breath blows it out, by an equation of its own", is: "a square frame with a soap film", entry: "soap-film.usda"),
            Example("printed-hook", "Printed hook", "square.stack.3d.up", "The same hook printed lying and standing", is: "two hooks printed in plastic", entry: "printed-hook.usda"),
            Example("tuning-fork", "Tuning fork", "tuningfork", "Which tone it gives when it is struck", is: "a tuning fork of aluminium", entry: "tuning-fork.usda"),
            Example("engine-camera", "Engine camera", "video", "How hard a running engine shakes it", is: "a camera on a post that watches an engine", entry: "engine-camera.usda"),
            Example("dropped-remote", "Dropped remote", "av.remote", "What a fall from a table does to its board", is: "a TV remote with its circuit board", entry: "dropped-remote.usda"),
            Example("side-table", "Side table", "table.furniture", "At what weight its thin column gives way", is: "a side table on one thin column", entry: "side-table.usda"),
            Example("pan-flute", "Pan flute", "music.note", "The chord that its four pipes give", is: "a small pan flute", entry: "pan-flute.usda"),
            Example("nest-box", "Nest box", "bird", "How hard a storm pushes on it", is: "a birdhouse", entry: "main.scad"),
            Example("oil-block", "Oil block", "arrow.triangle.branch", "What pressure it takes to share oil between two hoses", is: "a splitter for hydraulic hoses", entry: "main.scad"),
        ]),
        Group(name: "Moving parts", detail: "Take hold of a part and move it.", examples: [
            Example("robot-arm", "Robot arm", "gearshape.arrow.triangle.2.circlepath", "Four joints and a gripper", is: "a robotic arm with a gripper", entry: "robot-arm.usda"),
            Example("keepsake-box", "Keepsake box", "shippingbox", "Wood, stone and brass, with a hinged lid", is: "a small jewellery box with a hinged lid", entry: "keepsake-box.usda"),
            Example("hand", "Hand", "hand.raised.fingers.spread", "Bones, and the 36 tendons that move them", is: "the bones and tendons of a human hand", entry: "hand.usda"),
            Example("elbow", "Elbow", "figure.strengthtraining.traditional", "Seven muscles that swell as they shorten", is: "the bones and muscles of a human arm at the elbow", entry: "elbow.usda"),
        ]),
        Group(name: "Springs and cables", detail: "Press, pull and let go.", examples: [
            Example("kitchen-scale", "Kitchen scale", "scalemass", "A spring under a pan, and a needle that follows", is: "a scale to weigh food", entry: "kitchen-scale.usda"),
            Example("clothes-peg", "Clothes peg", "paperclip", "Two jaws that a wound spring shuts", is: "a peg for a washing line", entry: "clothes-peg.usda"),
            Example("overstretched-spring", "Overstretched spring", "ruler", "Pulled too far, it stays longer", is: "a coil spring beside a ruler", entry: "overstretched-spring.usda"),
            Example("block-and-tackle", "Block and tackle", "arrow.up.and.down", "Four strands share the load", is: "pulleys and a rope that lift a weight", entry: "block-and-tackle.usda"),
            Example("rope-on-a-bollard", "Rope on a bollard", "sailboat", "One turn holds a boat with a light hand", is: "a boat tied to a mooring post", entry: "rope-on-a-bollard.usda"),
            Example("stiff-cable", "Stiff cable", "cable.coaxial", "It rubs in its sleeve, so the weight stays where you leave it", entry: "stiff-cable.usda"),
            Example("catapult", "Catapult", "arrow.up.right", "A stretched cord throws a ball", is: "a catapult that throws a ball", entry: "catapult.usda"),
        ]),
        Group(name: "Mechanisms", detail: "Hinges, motors, screws and linkages, with their real weights and forces.", examples: [
            Example("drawer-box", "Box with a drawer", "archivebox", "A lid that stops when it is open, and a drawer that does not fall out", is: "a wooden box with a lid and a drawer", entry: "drawer-box.usda"),
            Example("servo-on-a-pico", "Servo on a Pico", "cpu", "A breadboard, three wires and a pointer that a servo turns", is: "a small servo wired to a Raspberry Pi Pico on a breadboard", entry: "servo-on-a-pico.usda"),
            Example("soft-lid", "Soft-closing chest", "shippingbox", "A damper lets the lid down slowly", is: "a chest whose lid closes softly", entry: "soft-lid.usda"),
            Example("ball-head", "Camera on a ball head", "camera", "It leans every way, as far as its rim lets it", is: "a ball head that holds a camera", entry: "ball-head.usda"),
            Example("cup-lift", "Arm that lifts a cup", "cup.and.saucer", "Two motors, and fingers that hold by friction", is: "a robotic arm that picks up a cup", entry: "cup-lift.usda"),
            Example("scissor-lift", "Scissor lift", "arrow.up.and.down", "A cable pulls, and crossed arms raise the platform", is: "a lifting platform on crossed arms", entry: "scissor-lift.usda"),
            Example("screw-jack", "Screw jack", "arrow.up.to.line", "One turn of the nut lifts it by 4 mm", is: "a jack that lifts with a screw", entry: "screw-jack.usda"),
            Example("breakaway-clip", "Breakaway clip", "link", "It lets go at 25 newtons", is: "a safety clip of a neck strap that lets go", entry: "breakaway-clip.usda"),
            Example("joystick", "Joystick", "gamecontroller", "It leans against its springs, and does not twist", entry: "joystick.usda"),
            Example("turntables", "Two turntables", "record.circle", "One keeps its speed, and a spring stops the other", entry: "turntables.usda"),
            Example("hand-crank-lamp", "Hand crank with a lamp", "lightbulb.max", "What you turn with is what the lamp makes", is: "a generator with a wheel to turn by hand", entry: "hand-crank-lamp.usda"),
            Example("joint-row", "Four joints in a row", "align.horizontal.center", "A pin, a slide, a ball and a weld", entry: "joint-row.usda"),
            Example("closed-loops", "Closed loops", "point.3.connected.trianglepath.dotted", "Two go round, and the welded one cannot", entry: "closed-loops.usda"),
        ]),
        Group(name: "With physics", detail: "They have weight, and rest, slide, roll and bounce as the real ones do.", examples: [
            Example("phone-stand", "Phone on a stand", "iphone", "Held by nothing but its weight", entry: "phone-stand.usda"),
            Example("roly-poly", "Roly-poly", "figure.roll", "Stands up again when it is pushed over", entry: "roly-poly.usda"),
            Example("stone-arch", "Stone arch", "building.columns", "Eleven loose stones, without mortar", entry: "stone-arch.usda"),
            Example("ramp", "Blocks on a ramp", "triangle.lefthalf.filled", "Nylon slides first, then oak, then rubber", entry: "ramp.usda"),
            Example("ball-run", "Ball run", "circle.dotted.and.circle", "A steel ball that felt brings to rest", entry: "ball-run.usda"),
            Example("bouncing-balls", "Bouncing balls", "basketball", "Rubber, oak and steel from the same height", entry: "bouncing-balls.usda"),
            Example("ball-and-glass", "Ball at a pane", "square.split.2x1", "A spring shoots it at 12 metres a second", entry: "ball-and-glass.usda"),
            Example("note-magnet", "Magnet and a note", "note.text", "It holds almost six kilograms", entry: "note-magnet.usda"),
            Example("shaker", "Two shaking trays", "arrow.left.and.right", "The fast one leaves its block behind", entry: "shaker.usda"),
            Example("puck-table", "Puck table", "circle.fill", "Flick it slantwise, and it stops on a straight line", entry: "puck-table.usda"),
            Example("six-forms", "Six forms of oak", "cube", "A block, an egg, a bar, a pill and a wedge, on a floor", entry: "six-forms.usda"),
            Example("hanging-basket", "Basket on a cord", "arrow.down.to.line", "It falls and jerks, and a study asks if the hook holds", is: "a basket that hangs from a hook on a cord", entry: "hanging-basket.usda"),
            Example("diving-board", "Diving board", "water.waves", "A study says how it bends, and that is how it swings", is: "a diving board with a weight on its end", entry: "diving-board.usda"),
            Example("two-ways", "Shelf worked out twice", "equal.square", "Physics bends it, a study solves it, and they agree", is: "a shelf of clear acrylic with a weight near its edge", entry: "two-ways.usda"),
        ]),
        Group(name: "Things that bend", detail: "Real materials that give way, spring back or stay bent.", examples: [
            Example("phone-case", "Phone case", "iphone", "Two clips hold a phone", entry: "phone-case.usda"),
            Example("sagging-shelf", "Sagging shelf", "books.vertical", "An oak board under 6 kg", entry: "sagging-shelf.usda"),
            Example("pressed-sponge", "Pressed sponge", "square.stack.3d.down.right", "Soft foam under a steel plate", entry: "pressed-sponge.usda"),
            Example("table-cloth", "Tablecloth", "table.furniture", "Cotton that falls over a table", entry: "table-cloth.usda"),
            Example("cable-clip", "Cable in a clip", "cable.connector", "It bends under its own weight", entry: "cable-clip.usda"),
            Example("thumb-in-clay", "Thumb in clay", "hand.point.down", "The dent stays", entry: "thumb-in-clay.usda"),
            Example("crushed-can", "Crushed can", "arrow.down.to.line", "Thin metal that folds and stays folded", entry: "crushed-can.usda"),
            Example("bent-metal", "Bent metal", "angle", "It springs back a little, and stays bent", entry: "bent-metal.usda"),
        ]),
    ]

    @concurrent func files() async -> [ProjectFile]? { folder.flatMap { try? ProjectStore.modelFiles(in: $0) } }
}
