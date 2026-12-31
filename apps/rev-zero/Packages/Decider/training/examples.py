"""Training text for one question: which of the app's examples already is what a person asks for, or none."""
import json,os,random,re
HERE=os.path.dirname(os.path.abspath(__file__));APP=os.path.join(HERE,"../../../App")
QUESTION="Is one of these already what the person wants to make?"
NOTHING="None of these: something else has to be made."
# The options as the app writes them (App/Agent/ExampleOffer.swift).
ALL={i:f"{name}: {meaning}." for i,name,meaning in re.findall(r'Example\("([\w-]+)", "([^"]+)", "[^"]+", "[^"]+", is: "([^"]+)"',open(os.path.join(APP,"Model/Example.swift")).read())}
R=random.Random(11)
# What people call each of them.
SAID={
"lantern":"lantern|camp lantern|camping light|portable lantern|storm lantern|lantern with a light inside|garden lantern|lantern for the patio",
"sensor-case":"sensor case|case for a sensor board|enclosure for an electronic sensor|housing for a sensor|box for a sensor circuit board|sensor enclosure with a lid",
"gearbox":"gearbox|gear box|gear reducer|reduction gearbox|speed reducer|housing with two gears|pair of meshing gears in a housing|transmission box|gear reduction in a case",
"heat-exchanger":"heat exchanger|gyroid heat exchanger|liquid cooler|exchanger for two liquids|water to water heat exchanger|compact heat exchanger",
"light-bracket":"lightweight bracket|lattice bracket|bracket with a lattice inside|light shelf bracket|strong but light shelf bracket|shelf bracket with an infill",
"desk-lamp":"desk lamp|table lamp|bedside lamp|study lamp|reading lamp|lamp for my desk|desk light|lamp with a tilting shade",
"keepsake-box":"keepsake box|jewellery box|jewelry box|memory box|trinket box|box for rings with a hinged lid|small wooden box with a hinge|treasure box with a lid",
"dive-light":"dive light|diving torch|underwater torch|underwater flashlight|dive torch|torch for scuba diving|waterproof flashlight for diving",
"bike-stem":"bike stem|bicycle stem|handlebar stem|handlebar clamp for a bike|stem for a mountain bike|bike handlebar mount|milled bicycle stem",
"keycaps":"moon keycap|keycap|keyboard key|key for a mechanical keyboard|artisan keycap|custom keycap|resin keycap",
"control-box":"control box|metal box for electronics|sheet metal enclosure|metal enclosure for electronics|electronics enclosure in sheet metal|steel case for electronics|metal instrument case",
"bearing-block":"bearing block|pillow block|plummer block|bearing housing|bearing mount|block that holds a bearing|bearing holder|mount for a shaft bearing",
"duct":"duct|duct adapter|square to round duct|vent adapter|air duct transition|rectangular to round adapter|duct transition|vent to hose adapter",
"grab-handle":"grab handle|grab bar|pull handle|handle bar|bent handle|bar handle|door pull|handle to hold on to",
"bottle":"bottle|water bottle|drinks bottle|bottle with a screw cap|flask|bottle with a threaded neck|threaded bottle|sports bottle",
"twisted-vase":"twisted vase|spiral vase|swirly vase|vase with a twist|twisting vase|vase that twists|vase with a spiral shape|twirled flower vase",
"storage-box":"storage box|stacking box|stackable bin|gridfinity bin|gridfinity box|stackable storage box|drawer organiser bin|gridfinity container",
"helical-gear":"helical gear|gear with slanted teeth|gear with angled teeth|gear with curved teeth|helical cog|slanted tooth gear",
"copper-lamp":"copper lamp|hanging lamp|pendant lamp|pendant light|copper pendant|ceiling lamp in copper|copper hanging light",
"bench-vise":"bench vise|bench vice|vise|vice|workbench vice|vice for my workbench|clamping vise|table vise|small vise",
"v8-engine":"V8 engine|V8|car engine|engine block with pistons|eight cylinder engine|V8 motor|petrol engine|combustion engine|engine model",
"gears-and-screws":"gears and screws|some gears and screws|standard gears and bolts|a few screws and gears|a set of screws and gears",
"fluted-vase":"fluted vase|ribbed vase|grooved vase|vase with grooves|vase with ribs|vase with flutes|vase with vertical grooves",
"dollhouse":"dollhouse|doll house|dolls house|doll's house|dolls' house|toy house for dolls|house for my daughter's dolls|miniature house for dolls",
"quadcopter":"quadcopter|drone|drone frame|quadrotor|FPV drone|quad drone|four rotor drone|quadcopter frame|small drone",
"chess-set":"chess set|chess pieces|chess board with pieces|full chess set|chess game|chessmen|set of chess pieces|chess board and all the pieces",
"gyroid-ball":"gyroid ball|gyroid sphere|ball made of gyroid|gyroid orb|sphere with a gyroid pattern|round gyroid",
"lattice-tube":"lattice tube|tube of struts|lattice cylinder|mesh tube|lattice pipe|tube made of a net",
"wave-shade":"lampshade|lamp shade|wavy lampshade|lampshade with waves|wavy lamp shade|rippled lampshade|light shade with waves",
"led-board":"LED board|circuit board with LEDs|LED circuit|PCB with LEDs|small LED PCB|LED circuit board|blinking light circuit board",
"two-sided-board":"two-sided circuit board|double-sided PCB|double sided board|PCB with parts on both sides|two sided PCB|circuit board with components on both sides",
"drawer-box":"box with a drawer|wooden box with a drawer|small chest with a drawer|box with a lid and a drawer|desk box with a drawer",
"soft-lid":"chest with a soft-closing lid|soft close chest|toy chest|blanket chest|chest with a lid that closes slowly|storage chest with a damped lid",
"ball-head":"ball head|tripod ball head|camera on a ball head|ball mount for a camera|ball joint camera mount|camera with a ball head",
"cup-lift":"arm that lifts a cup|robot arm holding a cup|arm that picks up a cup|gripper with a cup|robot that lifts a mug",
"scissor-lift":"scissor lift|lifting platform|scissor jack platform|lift table|scissor lift table|platform on crossed arms",
"screw-jack":"screw jack|jack with a screw|bottle jack|lifting screw|jack that lifts by turning|small screw jack",
"breakaway-clip":"breakaway clip|safety clip for a lanyard|lanyard clip|quick release clip for a lanyard|clip that lets go|breakaway buckle",
"robot-arm":"robot arm|robotic arm|robot arm with a gripper|mechanical arm|articulated robot arm|robotic gripper arm|desktop robot arm",
"wall-bracket":"steel bracket|bent steel bracket|L bracket|angle bracket|flat steel shelf bracket|metal strap bracket|L-shaped wall bracket",
"wall-hook":"wall hook|hook for coats|hook for the wall|coat peg|hook to hang a jacket on|metal coat hook",
"chocolate-bar":"chocolate bar|bar of chocolate|chocolate tablet|slab of chocolate|chocolate bar with squares",
"snap-clip":"snap clip|snap fit clip|battery door clip|snap-fit latch|clip for a battery cover|cantilever clip",
"gas-bottle":"gas bottle|gas cylinder|pressure vessel|small gas tank|compressed gas bottle|pressurised bottle",
"flywheel":"flywheel|fly wheel|heavy spinning wheel|flywheel on a shaft|inertia wheel",
"printed-hook":"printed hook|3D printed hook|plastic hook|hook printed two ways|two printed hooks",
"heat-sink":"heat sink|heatsink|cooling fins for a chip|chip cooler with fins|finned cooler|aluminium heat sink",
"tea-mug":"glass of tea|glass mug of tea|mug with hot tea|glass tea cup|cup of hot tea",
"stove-shield":"stove heat shield|heat shield for a stove|heat shield behind a wood stove|metal sheet behind a stove|wall shield for a stove",
"ice-tray":"ice cube tray|ice tray|tray for ice cubes|ice cube mould|ice mould",
"plant-pot":"plant pot|flower pot|pot for a cactus|clay plant pot|pot for a houseplant|flowerpot",
"pot-lid":"glass pot lid|lid for a pot|glass lid for a pan|saucepan lid|pan lid|lid for a cooking pot",
"hand":"human hand|hand skeleton|skeleton hand|anatomical hand|bones of a hand|hand with tendons|hand with all its tendons|anatomy model of a hand",
"elbow":"human elbow|elbow joint|anatomical elbow|elbow with biceps and triceps|bones and muscles of an arm|anatomy model of an elbow|arm muscles",
"kitchen-scale":"kitchen scale|kitchen scales|weighing scale|spring scale|scale to weigh food|scale with a dial|baking scale",
"clothes-peg":"clothes peg|clothespin|clothes pin|washing line peg|wooden peg|laundry peg|peg for laundry",
"overstretched-spring":"overstretched spring|stretched spring|spring that is pulled too far|coil spring beside a ruler|spring tester|worn-out spring",
"block-and-tackle":"block and tackle|pulley system|pulleys and a rope|hoist with pulleys|rope hoist|pulley hoist|set of pulleys",
"rope-on-a-bollard":"rope on a bollard|bollard with a rope|mooring post|boat tied to a bollard|mooring bollard|boat at a quay",
"catapult":"catapult|toy catapult|small catapult|catapult that throws a ball|ball launcher|onager|desktop catapult"}
SAID={k:v.split("|") for k,v in SAID.items()}
# What could be two of them. Only one of the two is among the options then.
PLAIN={"vase":["twisted-vase","fluted-vase"],"flower vase":["twisted-vase","fluted-vase"],"circuit board":["led-board","two-sided-board"],"PCB":["led-board","two-sided-board"],"lamp":["desk-lamp","copper-lamp"],"light":["desk-lamp","copper-lamp","lantern"],"box with a lid":["keepsake-box"],"gear":["helical-gear","gears-and-screws"],"shelf bracket":["light-bracket","wall-bracket"],"bracket":["light-bracket","wall-bracket"],"hook":["wall-hook","printed-hook"],"box":["storage-box","keepsake-box"],"handle":["grab-handle"],"engine":["v8-engine"],"tube":["lattice-tube"]}
ASK="{}|{}|{}|{} please|a {}|a {}|a {}|make a {}|make me a {}|I want a {}|I'd like a {}|design a {}|can you make a {}|create a {}|build me a {}|model a {}|I need a {}|could you draw a {} for me|let's make a {}|a {} for my son|I want to print a {}|3D model of a {}|a nice {}|a simple {}|show me a {}|give me a {} to start with|new {}|a {} please|how about a {}|a {} for the living room|something like a {}".split("|")
PART="{p} for my {x}|{p} for a {x}|a {p} for the {x}|{p} of a {x}|a {p} that fits my {x}|replacement {p} for a {x}|{p} for an old {x}|I need a {p} for my {x}|make a {p} for our {x}|my {x} needs a new {p}|just the {p} of a {x}|a {p} to go on a {x}|{x} {p}".split("|")
PARTS="stand|hook|cover|lid|cap|knob|holder|wall mount|hinge|door|foot|leg|clip|bracket|case|carrying box|adapter|base|shelf|spacer|washer|battery cover|cable clip|rack|tray|label|screw|strap|dust cover|bag clip|guard|support|window|handle|button|spare part|wrench|tool|display stand|roof|wheel|plug|frame|sticker|holder with two arms|box|charger|storage rack|protector|bumper|propeller|bishop|switch|bulb socket|gasket".split("|")
OTHER="plant label|mug|cup|plate|bowl|phone stand|tablet stand|laptop riser|headphone hook|coat hook|bird house|bird feeder|name sign|door sign|key ring|keychain|cookie cutter|toy car|toy boat|toy train|dinosaur|cat figurine|dog bowl|watering can|soap dish|toothbrush cup|toilet roll holder|towel rail|pen holder|pencil cup|desk tidy|card holder|wallet|business card stand|dice|dice tower|board game insert|puzzle|spinning top|yo-yo|whistle|comb|hair clip|ring|bracelet|earrings|pendant for a necklace|badge|medal|trophy|bookmark|bookend|picture frame|clock|clock face|watch stand|camera mount|tripod foot|lens cap|microphone stand|cable clip|cable organiser|plug cover|light switch cover|spool holder|funnel|scoop|spatula|egg cup|napkin ring|coaster|trivet|bottle opener|jar lid|jar|cup holder|bag clip|curtain ring|shower head|hose connector|pipe clamp|pipe elbow|flange|pulley|spring|washer|spacer|knob|drawer pull knob|hinge|door stop|wedge|caster wheel|wheel|tyre|bike light mount|bike pedal|bolt|nut|threaded rod|crank|camshaft|piston|connecting rod|worm gear|bevel gear|rack and pinion|sprocket|spur gear|planetary gear|differential|clutch|turbine|fan blade|propeller|rocket|rocket fin|airplane|glider|helicopter|boat hull|submarine|car|truck|tractor|train track|bridge|tower|castle|church|skyscraper|garage|shed|tent peg|birdbath|table|chair|stool|bench|shelf|bookcase|bed frame|drawer|cupboard|skateboard|snowboard binding|helmet|mask|glasses frame|shoe insole|glove box|tool holder|screwdriver handle|hammer|wrench|clamp|drill guide|sanding block|ruler|protractor|caliper|marble run|building block|robot|robot dog|walking robot|robot wheel|exoskeleton hand|prosthetic hand|raspberry pi case|arduino case|battery holder|speaker box|guitar pick|violin bridge|flute|drum|ocarina|star|heart|snowflake|Christmas bauble|Easter egg|pumpkin|ghost|skull|dragon|unicorn|mushroom|tree|flower|leaf|fish|shell|moon|globe|pyramid|cube|cone|torus|Möbius strip|Klein bottle|vase for one tulip that hangs on a wall|checkers board|domino set|backgammon board|go stones|birthday candle holder|candle stick|tea light holder|torch|flashlight|headlamp|street lamp|lighthouse|bearing|ball bearing|shaft|coupling|radiator|water pump|fan duct for a printer|air vent grille|sieve|colander|cup with a handle|teapot|kettle|thermos cup|ashtray|litter box|cat toy|fish tank filter|aquarium castle|hydroponic tower|seed tray|garden trowel".split("|")
VAGUE="hello|hi there|what can you do|help|help me|surprise me|something useful|I have an idea|make something|I don't know what to make|a gift for my mum|something for the kitchen|something for my garden|a toy|a toy for a cat|something with gears that moves in a new way|thanks|what is this|how does this work|can you read a drawing|let's start|start a new project|a spare part|a prototype|a part for my car|fix my broken part|copy this part|what's the best way to print this|something round|a small thing|decoration|a present for a friend who likes music".split("|")
def speak(w):
    w=re.sub(r"\b([Aa]) (?=[aeiouAEIO]|LED|FPV|8)",r"\1n ",w)
    if R.random()<.3:w=w[0].upper()+w[1:]
    elif R.random()<.2:w=w.lower()
    return w+(R.choice([".","!"]) if R.random()<.12 else "")
def write(x):
    f=R.choice(ASK);return f.format(x)
def questions(n):
    """Ready to train on: (question and text, options, place of the right one)."""
    seen={re.sub(r"[^a-z0-9 ]","",c["words"].lower()) for c in cases()};out=[]
    while len(out)<n:
        r=R.random();want=[]
        if r<.45:want=[R.choice(list(SAID))];w=write(R.choice(SAID[want[0]]))
        elif r<.52:w=R.choice(list(PLAIN));want=[R.choice(PLAIN[w])];drop=[x for x in PLAIN[w] if x!=want[0]];w=write(w)
        elif r<.76:
            k=R.choice(list(SAID));w=R.choice(PART).format(p=R.choice(PARTS),x=R.choice(SAID[k]))
        elif r<.97:w=write(R.choice(OTHER))
        else:w=R.choice(VAGUE)
        w=speak(w);bare=re.sub(r"[^a-z0-9 ]","",w.lower())
        # A bare name has to be learned. Anything longer that was written by hand is not trained on.
        if len(bare.split())>2 and bare in seen:continue
        keep=[k for k in ALL if not(.45<=r<.52 and k in drop)];R.shuffle(keep);keep=keep[:R.choice([5,9,14,28])]
        if want and want[0] not in keep:
            # The app can lose an example, and then nothing is it.
            if R.random()<.85:keep[R.randrange(len(keep))]=want[0]
            elif .45<=r<.52:continue
            else:want=[]
        out.append((f"{QUESTION} The person says: {w}",[ALL[k] for k in keep]+[NOTHING],keep.index(want[0]) if want else len(keep)))
    print("examples: rows",len(out),flush=True);return out
def cases(path=os.path.join(HERE,"examples.txt")):
    """The requests written by hand."""
    out=[];last=False
    for l in open(path):
        if l.startswith("# From here on"):last=True
        if "=>" not in l or l[0]=="#":continue
        w,k=l.rsplit("=>",1);out.append(dict(words=w.strip(),want=[x.strip() for x in k.split("|")],last=last))
    return out
def ask(c):return f"{QUESTION} The person says: {c['words']}",[*ALL.values(),NOTHING]
def measure(choose,cs,show=False,least=.7):
    """Counts: right, not offered though it is one, and offered wrongly. `least` is `may_offer` in the core."""
    t=dict(right=0,missed=0,wrong=0);ids=[*ALL,"-"]
    for c,p in zip(cs,choose([ask(c) for c in cs])):
        i=max(range(len(p)),key=p.__getitem__);got=ids[i] if p[i]>=least else "-"
        k="right" if got in c["want"] else "missed" if got=="-" else "wrong";t[k]+=1
        if show and k!="right":print(k,"|",c["words"],"|",ids[i],int(p[i]*1000))
    return dict(t,of=len(cs))
if __name__=="__main__":
    for c in cases():
        if len(c["want"])==1:print(json.dumps(dict(question=QUESTION,text="The person says: "+c["words"],options=ask(c)[1],answer=[*ALL,"-"].index(c["want"][0])),ensure_ascii=False))
