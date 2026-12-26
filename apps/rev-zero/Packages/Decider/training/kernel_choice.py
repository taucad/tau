"""Training questions about how a new model is best made: requests put together from lists.

Nothing here is copied from the requests written by hand. `kernel_choice.txt` was looked at while this text was improved.
`kernel_choice_check.txt` was written before that and is only for measuring. The question and the options are the ones in
App/Agent/KernelChoice.swift."""
import json, os, random
from data import small, hard
R = random.Random(23)
QUESTION = "How is what the person asks for best made?"
KINDS = ["solids", "exact", "other"]
OPTIONS = [
    "From simple solids: an ordinary object, a print, a toy, a mechanism, gears, threads, a pattern or letters.",
    "As an exact shape: for a STEP file, a machine shop or a mould, or with blended edges, an even hollow wall, a loft or a bent bar.",
    "Not at all: it is a question, a command or talk, and no new object.",
]
A = lambda s: R.choice(s.split("|"))
# Objects whose character is in the shape itself.
FLOWING = "vacuum cleaner nozzle|hair dryer body|electric razor housing|joystick grip|camera grip|bicycle saddle base|door lever|car door mirror housing|spoon|ladle|teapot|watering can spout|wine decanter|soap bottle|cosmetics jar with thick rounded shoulders|headphone ear cup|steering wheel|walking cane handle|hammer handle|shoe last|surfboard fin|propeller blade|aeroplane wing with a changing profile|air scoop|turbo inlet|volute|bell mouth|nozzle that narrows evenly|vent that turns from an oval into a slot|adapter from a square tube to a round one|ski boot buckle|remote control shell|earbud case|smart watch case|phone case with soft edges|bicycle handlebar|roll bar|towel rail made of one tube|bent wire shelf support|S hook of round steel|spring steel clip bent from a rod|exhaust pipe with two bends|cooling pipe that snakes back and forth|refrigerant line|tube frame for a chair|carabiner|shackle|thermos body|bath tub|wash basin|sink bowl|toilet seat|cast bracket with soft transitions|forged connecting rod|wrench with blended jaws|rocker arm|pump casing|gearbox cover, cast|elbow that narrows from a wide mouth to a small pipe|hood that goes from a long slot to a round hose|collector where three tubes merge into one|splitter that divides one tube into two|wire hanger for a picture|wire basket handle|ring bent from a piece of wire|tent peg bent from rod|hook forged from one bar|cast lever with rounded edges|die cast housing with ribs|bicycle brake lever|tap handle with soft curves|ship propeller|canoe hull|aircraft fuselage section|saddle|mask that follows the face|bottle with a waist".split("|")
# The kernel said by name decides, whatever the object is.
NAMED = ["use {k} to make {a}", "with {k}: {b}", "{k}, please: {b}", "do {a} in {k}", "{b} using {k}", "I want {a} done in {k}", "{b}, {k} please"]
KERNELS = [["OpenSCAD", "openscad", "Open SCAD"], ["Replicad", "replicad", "the exact kernel", "exact shapes"]]
MADE = "flange|manifold|motor plate|bearing block|shaft|spindle|pulley|coupling|clamp block|mounting plate|gearbox housing|valve body|piston|cylinder head|heat exchanger plate|optical mount|fixture plate|vice jaw|tool holder|lens barrel|connector shell|battery tray|instrument panel|hinge leaf|lever arm|yoke|bracket|enclosure|adapter plate|bushing|nozzle|sensor housing|wheel hub|cam|knob|spacer|cover|lid|handle|case".split("|")
WHY = " as a STEP file| in STEP format|, I need the STEP| that I can open in Fusion 360| for import into SolidWorks| to edit later in Onshape| for my CAD program| for the CNC mill| to be machined from steel| that a machinist can make| for a five axis mill| for a machine shop| to be turned on a lathe| in anodised aluminium, milled| for injection moulding| for a mould, with draft on every side| for vacuum casting| with tolerances to ISO 286| with a g6 fit| with fillets on all inner corners| with a 4 mm fillet along the top edge| with every edge blended| with smooth fillets where it meets the base| with an even 2 mm wall all round| hollowed to the same thickness everywhere| with real curves instead of little flat faces| as an exact solid| as a precise B-rep| in Replicad| with Replicad, please| using the exact kernel| folded from sheet metal, 1 mm| with bend reliefs, laser cut and folded| lofted between two outlines| swept along a curved path".split("|")
PLAIN = "|||||||| in OpenSCAD| with OpenSCAD please| that I can 3D print| for my 3D printer| printed without supports| in blue| for my kitchen| for the kids| with my name on it| {n} mm tall| {n} by {m} mm| with a star pattern| with two screw holes| with holes in the sides| with a hexagon grid| about as big as my hand| in two colours| as a present| with rounded corners| that looks modern| sturdy please| with snap fits| with a thread".split("|")
# What people name by its use.
USE = "something to {v} {x}|something that can {v} {x}|a thing to {v} {x}|a part to {v} {x}|a little helper to {v} {x}|I need something to {v} {x}|a way to {v} {x}".split("|")
VERBS = "hold|hang|keep together|store|sort|label|prop up|lift|raise|protect|cover|carry|stack|space out|wedge|clip together|organise".split("|")
THINGS = "my pens|the remote|two boards|my tools|a tablet|the window|paint brushes|my earrings|spare batteries|small screws|the garden hose|cables|my notebooks|a plant|the bin lid|spoons|toy cars|a shelf|the kettle lid|seed packets|coins|a torch|my bike helmet|guitar picks|the laptop|a picture frame|bottles|sewing thread".split("|")
SIZED = "washer {n} outer {m} inner|bushing {n} by {m} with a hole through it|{n} mm ring|block {n} x {m} x {n}|plate {n} by {m} with four holes|tube {n} outside, {m} inside|{n}mm cube|disc {n} across and 5 thick|{n} mm guard for a fan|rod {n} mm long with a thread|bolt M{k}|nut M{k}|M{k} knob|hex standoff M{k}|box {n} by {m}|rack for {k} bottles|stand for {k} spoons|holder with {k} slots|case for {k} coins|crate {n} wide".split("|")
FIGURES = "fox|bear|frog|penguin|horse|elephant head|dragon|turtle|unicorn|rabbit|whale|lion|snail|skull|angel|heart|moon|leaf|flower".split("|")
FIGURED = "{f} figure|{f} statue|a faceted {f}|{f} night light|{f} shaped box|{f} pendant|{f} magnet|{f} puzzle|{f} cut out of a plate|tray with {f} shapes cut out|bookmark with a {f}|{f} stamp|picture frame with a {f}".split("|")
MORE = "bevel gear|worm gear|gear with {n} teeth|threaded cap|nut and washer|wood screw|ratchet|puzzle cube|board game piece|chess board|sign for the door|house number {n}|badge with the word {w}|letters that spell {w}|comb|grid of holes|speaker grille|voronoi bowl|spiral staircase|garden gnome|robot figure|tree|snowman|pumpkin|rocket|train wagon|race track|dice with {n} sides|braille sign|stamp with {w}|coin holder|pill organiser|spice rack|shoe rack|sorting tray|lattice cube|gyroid block|pyramid with steps|model of a church|bridge with arches|windmill that turns|music stand|plant tag with {w}|bird bath|coat rack|LED strip channel|battery dispenser|tealight house|money box|yoyo|kazoo|tic tac toe set|domino set|block with {n} holes|simple cube|sphere on a plate|cone|cylinder with a hole|tower of blocks".split("|")
ASK = ["{a}", "make {a}", "Make me {a}", "I need {a}", "I want {a}", "design {a}", "create {a}", "can you make {a}", "could you model {a}", "{b}", "{b}", "{b} please", "build {a}", "I'd like {a}", "draw {a} for me", "let's make {a}", "how about {a}", "we need {a}", "new project: {b}", "help me design {a}"]
CAN = "can you {d} {p}?|could you {d} {p}?|are you able to {d} {p}?|do you {d} {p}?|is it possible to {d} {p}?"
DO = "make parts for|design things for|write files for|work with|send files to|export to|talk to|open files from"
PLACES = "a milling machine|a lathe|a laser cutter|a resin printer|a foundry|my workshop|a sheet metal shop|FreeCAD|Fusion|Blender|my slicer|a Bambu printer|an engineer|a mould maker"
TALK = "what can I ask you?|who made you?|hi there|good morning|thank you|perfect|great job|ok|sure, go on|no|stop|cancel that|undo|go back|help|open the settings|show my projects|open the {o} project|find the {o} I made last week|delete the {o}|rename the {o} to {w}|copy the {o} project|share the {o}|open the {o} example|show me an example of {a}|is there an example of {a}?|how many projects do I have?|what is {a}?|what is a fillet?|what is the difference between STEP and STL?|what does lofting mean?|can I open STEP files here?|do you support SolidWorks?|which kernel should I use?|what is Replicad?|what is OpenSCAD?|always use Replicad from now on|set the kernel to OpenSCAD|turn the grid off|make the app light|follow the phone's appearance|switch to Claude|use the best model|think harder|what is PLA?|is PLA food safe?|which nozzle should I buy?|how do I print without supports?|what tolerance do I need for a press fit?|how thick should a wall be?|how much does aluminium weigh?|is CNC better than 3D printing?|how much does milling cost?|how do I send this to a machine shop?|why is it so slow?|what did we do yesterday?|do you remember my {o}?|how do I sign in?|how much does this cost?|what's the weather?|tell me a joke|can you hear me?|I have an idea|let me think|wait a moment|does it work offline?|can I use it in AR?|where are my files?|what does the parts button do?|create an empty project called {w}|close this|make the text on the screen bigger|which printer do you recommend?".split("|")
WORDS = "Sam|Ada|Welcome|Garage|Mum|Tea|Lab 4|Nora|Open|Milo".split("|")
def art(x): return x if x[0].isdigit() or x.split()[0] in ("letters", "tic") else ("an " if x[0].lower() in "aeiou" else "a ") + x
def fill(t): return t.format(k=R.choice([3, 4, 5, 6, 8, 10, 12]), f=R.choice(FIGURES), v=R.choice(VERBS), x=R.choice(THINGS), n=R.choice([5, 6, 8, 12, 20, 32, 45, 60, 80, 120]), m=R.choice([10, 25, 40, 70, 150]), w=R.choice(WORDS), o="{o}", a="{a}", b="{b}")
def ask(thing, why): return R.choice(ASK).replace("{a}", art(thing)).replace("{b}", thing) + why
def one():
    k = R.choice([0, 0, 1, 1, 2]); r = R.random()
    if k < 2 and R.random() < .05: x = fill(R.choice(small + MADE + MORE)); t = R.choice(NAMED).format(k=R.choice(KERNELS[k]), a=art(x), b=x)
    elif k == 0 and r < .1: t = fill(R.choice(USE))
    elif k == 0 and r < .2: t = R.choice(["", "", "make ", "I need "]) + fill(R.choice(SIZED))
    elif k == 0 and r < .28: t = ask(fill(R.choice(FIGURED)).removeprefix("a "), "")
    # An engineer's part with an everyday reason, so that its name alone does not make it exact.
    elif k == 0 and r < .36: t = ask(R.choice(MADE), fill(R.choice([w for w in PLAIN if w and "thread" not in w])))
    elif k == 0: r = R.random(); t = ask(fill(R.choice(small) if r < .5 else R.choice(MORE) if r < .85 else R.choice(hard)), fill(A("|".join(PLAIN))))
    elif k == 1:
        # The same objects as above, so that the reason decides and not the name.
        t = ask(R.choice(FLOWING), R.choice(["", "", "", " with soft edges", ", all edges blended", ", one smooth shape", ", cast in metal", ", nothing sharp", " that feels good in the hand", f" about {R.randint(5, 30)} cm long", R.choice(WHY)])) if r < .5 else ask(R.choice(MADE) if r < .8 else R.choice(small), R.choice(WHY))
    elif r < .15: t = A(CAN).format(d=A(DO), p=A(PLACES))
    else: t = fill(R.choice(TALK)); o = R.choice(small + MORE[:3] + FLOWING); o = fill(o); t = t.replace("{o}", o).replace("{a}", art(o))
    if R.random() < .3: t = t.lower()
    elif R.random() < .5: t = t[0].upper() + t[1:]
    if k < 2 and R.random() < .15: t = R.choice(["hey, ", "um ", "so ", "ok ", "please "]) + t[0].lower() + t[1:]
    if R.random() < .1 and len(t) > 8: i = R.randrange(1, len(t) - 1); t = t[:i] + t[i + 1:]
    if R.random() < .3 and t[-1].isalnum(): t += "."
    return t, k
SETS = [os.path.join(os.path.dirname(os.path.abspath(__file__)), name) for name in ("kernel_choice.txt", "kernel_choice_check.txt")]
def cases(path=SETS[0]):
    """The requests written by hand."""
    for line in open(path):
        kind, words = line.strip().split(" ", 1); yield words, KINDS.index(kind)
def row(words, k): return QUESTION + " The person says: " + words, OPTIONS, k
def questions(n):
    """Ready to train on: (question and text, options, place of the right one)."""
    held = {w.lower().strip(". ") for path in SETS for w, _ in cases(path)}; out = []
    while len(out) < n:
        t, k = one()
        if t.lower().strip(". ") not in held: out.append(row(t, k))
    return out
def measure(choose, path):
    """How many are right, how many the app decides by its rule (`making` in core/src/protocol/kernel.rs), and which of those wrongly."""
    asked = list(cases(path)); right = decided = 0; wrong = []
    for (words, k), p in zip(asked, choose([row(w, k)[:2] for w, k in asked])):
        right += max(range(3), key=p.__getitem__) == k
        kernel = 0 if p[0] >= .85 and p[1] < .15 else 1 if p[1] >= .85 and p[0] < .15 else None
        decided += kernel is not None
        if kernel is not None and kernel != k: wrong.append((KINDS[k], words, [round(x, 2) for x in p]))
    return dict(right=right, of=len(asked), decided=decided, wrong=wrong)
if __name__ == "__main__":
    for words, k in (c for path in SETS for c in cases(path)): print(json.dumps(dict(question=QUESTION, text="The person says: " + words, options=OPTIONS, answer=k), ensure_ascii=False))
