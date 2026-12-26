"""Training questions about parameters: requests put together from lists, on models put together from lists.

The app's own reader (core/examples/adjust.rs) turns each into the questions the app would ask."""
import json, os, random, re, subprocess
R = random.Random(11)
BIN = os.environ.get("ADJUST", "../../../core/target/release/examples/adjust")
NONE = object()
# What a size is called, how it is explained, and what people say for more and less of it.
DIMS = {
 "height": (["height", "tall", "h"], ["How tall {p} is", "Height of {p}", "From the bottom to the top of {p}"], "taller|higher|raise", "shorter|lower|less tall", "height", "tall|high"),
 "width": (["width", "w"], ["How wide {p} is", "Width of {p}", "From side to side"], "wider|broader", "narrower|slimmer|less wide", "width", "wide|across"),
 "length": (["length", "len"], ["How long {p} is", "Length of {p}", "From end to end"], "longer|extend", "shorter|less long", "length", "long"),
 "depth": (["depth"], ["How deep {p} is", "Depth of {p}", "From front to back"], "deeper", "shallower|less deep", "depth", "deep"),
 "thickness": (["thickness", "thick"], ["How thick {p} is", "Thickness of {p}", "Material thickness"], "thicker|sturdier|fatter|chunkier", "thinner|slimmer|less thick", "thickness", "thick"),
 "diameter": (["diameter", "dia", "d"], ["Diameter of {p}", "How wide {p} is", "Across {p}"], "bigger|larger|wider", "smaller|narrower", "diameter|size", "in diameter|wide|across"),
 "radius": (["radius"], ["Radius of {p}"], "bigger|larger", "smaller", "radius", "in radius"),
 "angle": (["angle", "tilt"], ["Angle of {p}", "How far {p} leans", "Tilt of {p} in degrees"], "steeper|tilt more|lean further", "flatter|less steep|tilt less|more upright", "angle|tilt", "degrees"),
 "spacing": (["spacing", "gap", "distance"], ["Distance between {p}", "Gap between {p}", "Space from one to the next of {p}"], "further apart|more spread out|more space between", "closer together|closer|less space between", "spacing|gap|distance", "apart"),
 "count": (["count", "", "number"], ["How many {p} there are", "Number of {p}", "How many {p}"], "more|additional|add some", "fewer|less|not so many", "number", ""),
 "size": (["size"], ["Size of {p}", "How big {p} is"], "bigger|larger|enlarge", "smaller|tinier|shrink", "size", ""),
 "offset": (["offset", "position", "shift"], ["How far {p} sits from the middle", "Position of {p}"], "further out|further along", "further in|closer to the middle", "position|offset", "out"),
 "reach": (["reach", "projection"], ["How far {p} sticks out"], "stick out more|reach further|longer", "stick out less|shorter", "reach", "out"),
}
# Sizes with words of their own: names, explanation, what asks for more, for less, and for a number.
OWN = [
 ("corner radius|rounding|edge radius|corner rounding|fillet radius", "How round the corners are|Rounding of the edges", "rounder corners|round the corners more|softer corners|more rounded|softer edges|bigger rounding|the corners are too sharp", "sharper corners|less rounded|crisper edges|less rounding|the corners are too round|make the corners sharper", "corners {v}|round the corners by {v} mm|a corner radius of {v}|the corners should be {v} mm|{v} mm corners"),
 ("clearance|fit gap|tolerance|play|slide gap", "Gap so that the parts slide|Space between the parts that fit together", "looser fit|make it looser|it is too tight|more play|it sticks|more clearance|the parts are too tight", "tighter fit|make it tighter|it is too loose|less play|it wobbles|less clearance|it rattles", "{v} mm of clearance|a clearance of {v}|clearance {v} mm|a gap of {v} mm"),
 ("text size|font size|text height|lettering height|letter size", "Height of the letters|How big the words are", "bigger text|larger letters|make the text bigger|the writing is too small|bigger words|bigger writing", "smaller text|smaller letters|make the text smaller|the writing is too big|smaller writing|tinier letters", "text {v} mm high|letters {v} mm tall|make the letters {v}|the text should be {v} mm"),
 ("engraving depth|text depth|relief|emboss height", "How far the letters go into the surface|How far the pattern stands out", "deeper engraving|engrave it deeper|make it stand out more|more relief|raise the pattern more", "shallower engraving|less relief|engrave it less deep|make it stand out less", "engrave it {v} mm deep|{v} mm of relief|engraving {v} mm deep"),
 ("opening|gap width|jaw opening|mouth", "How far it is open|Width of the opening", "open it more|open it further|a wider opening|open it up a bit", "close it a bit|close it more|a narrower opening|close it up a little", "open it to {v}|an opening of {v} mm|open {v} mm"),
 ("smoothness|resolution|detail|segments per circle", "How smooth round shapes are", "smoother|make it smoother|more detail|finer curves", "coarser|less smooth|less detail|rougher", "smoothness {v}|set the detail to {v}"),
 ("twist|twist angle|total twist", "How far it twists from bottom to top", "twist it more|more twist|a stronger twist", "twist it less|less twist|a weaker twist", "twist it {v} degrees|a twist of {v}|twist {v} degrees"),
 ("taper|flare", "How much wider it is at the top", "more taper|flare it more|more flared", "less taper|straighter|flare it less", "a taper of {v}|taper {v}"),
]
SINGLE = "wall|base|lid|top|bottom|handle|rim|lip|neck|spout|foot|stem|arm|back|front|shelf|seat|tray|drawer|door|roof|floor|frame|plate|bracket|hook|ring|knob|dial|shade|cap|cover|body|hole|slot|groove|bore|shaft|hub|blade|wing|tail|nose|tower|step|channel|pocket|cable hole|screw hole|mounting hole|finger|jaw|clip|spring|pin|peg|post|rail|bar|rod|tube|pipe|nozzle|flange|rib|gusset|divider|compartment|window|chimney|pedestal|bowl|saucer|cup|text|letter|border|corner|edge|label|insert|sleeve|collar|bezel|visor|strap|loop|notch|ledge|cushion|crown|petal|leaf|branch|panel|backrest|armrest|grip|stand|column|beam|fence|gate|pillar|bridge|ramp|bearing|fillet|thread|weight|magnet".split("|")
PLURAL = "holes|legs|shelves|drawers|slots|ribs|spokes|teeth|blades|petals|fins|steps|columns|rows|screws|screw holes|magnets|windows|vents|compartments|dividers|hooks|pegs|turns|sides|facets|waves|layers|segments|rings|bars|slats|studs|buttons|fingers|feet|wings|arms|notches|grooves|strands|cells|tiles|panels|pockets|openings|drain holes|beads|leaves|branches|points|links|keys|pins|stripes|knobs|lugs|perforations|ridges|bolts".split("|")
OBJ = "vase|lamp|desk tidy|birdhouse|planter|speaker stand|napkin holder|tea light holder|bottle rack|wall hook|soap dish|chess piece|chair|stool|table|toy car|rocket|jewellery box|drawer organiser|cable clip|headphone hanger|bookend|coaster|tray|candle holder|clock|picture frame|toothbrush holder|spice rack|key hanger|door stop|funnel|spool|pulley|fan|enclosure|jar|bucket|bowl|basket|stand|mount|clamp|spacer|flange|nozzle|knob|tool rack|pen cup|trophy|lantern|bench|ramp|castle|tower|bridge|boat|house|cutter|puzzle|dice|ring|bracelet|comb|scoop|adapter|gearbox|wheel|coupling|manifold|duct".split("|")
SWITCH = "lid|handle|base|feet|drainage|magnets|screw holes|hinge|clip|spout|rim|cable slot|divider|saucer|backplate|supports|chamfer|rounded edges|text|border|hanging hole|lip|window|door|roof|chimney|light|lamp|flag|shade|cover|grille|vents|ribs|lattice|holes|logo|stand|tray|cushion|pattern|ridge|guard|non slip feet|locking tab|mounting ears|strap slots|thumb notch|countersinks|threads|bolts|washers|cap|collar|plug".split("|")
CHOICE = {"style": "modern|classic|rustic|minimal|art deco|industrial", "shape": "round|square|hexagon|octagon|oval|triangle|star|heart", "pattern": "plain|stripes|honeycomb|dots|spiral|weave|diamonds|leaves|bricks|grid", "finish": "matte|gloss|brushed|polished|satin", "color": "red|blue|green|yellow|black|white|grey|orange|pink|purple|teal|gold|silver|brown", "material": "steel|brass|copper|walnut|pine|glass|plastic|leather", "size preset": "small|medium|large|extra large", "edge": "sharp|rounded|bevelled|chamfered", "mounting": "screws|tape|magnets|hook", "font": "sans|serif|script|stencil|bold", "drive": "hex|slotted|torx|phillips", "lid type": "hinged|screw on|snap on|sliding", "profile": "straight|tapered|curved|fluted|twisted"}
WORDS = "Hello|Kitchen|Leo|Ada Lovelace|Lab 3|Welcome home|Office|2028|Do not touch|Nina's room|Tea|Coffee|B12|Happy birthday|Max|Studio|No entry|The Smiths|Storage|Room 4|Papa|Bikes|Exit".split("|")
PRE = ["", "", "", "", "", "please ", "can you ", "could you ", "hey, ", "I want ", "I'd like ", "now ", "let's ", "maybe "]
END = ["", "", "", "", "", "", " please", " a little", " a bit", " a lot", " much", "", " thanks", " now", " if you can"]
A = lambda s: R.choice(s.split("|"))
def ident(words):
    w = [x for x in words.replace("-", " ").split() if x]
    return "_".join(w) if R.random() < .7 else w[0] + "".join(x.capitalize() for x in w[1:])
def number(dim):
    if dim == "count": return R.randint(2, 24)
    if dim == "angle": return R.choice([10, 15, 20, 30, 45, 60])
    if dim in ("thickness", "spacing"): return R.choice([1.6, 2, 2.4, 3, 4, 5, 6, 8])
    return R.choice([4, 5, 6, 8, 12, 20, 25, 40, 55, 70, 90, 110, 140, 180])
def said(v):
    words = "zero one two three four five six seven eight nine ten eleven twelve".split()
    return words[v] if isinstance(v, int) and v < 13 and R.random() < .5 else str(v)

def model():
    """A few parameters. Each is a dict that knows how people speak of it."""
    obj = R.choice(OBJ); ps = []; names = set(); n = R.randint(2, 11)
    def put(p, words, line, note, group):
        name = ident(words)
        if name in names or not name[0].isalpha(): return
        names.add(name); p.update(name=name, line=line.format(n=name), note=note, group=group); ps.append(p)
    for dim in R.sample(["height", "width", "length", "depth", "diameter", "size", "angle", "thickness"], R.randint(0, 3)):
        d = DIMS[dim]; v = number(dim)
        put(dict(kind="number", dim=dim, part=None, obj=obj, value=v), R.choice([dim, dim, "overall " + dim, "total " + dim, obj + " " + dim]), "{n} = %s;" % slider(v, dim), R.choice(d[1]).format(p="the " + obj), R.choice([obj, "size", "", "main"]))
    parts = R.sample(SINGLE, 4)
    while len(ps) < n:
        k = R.random()
        if k < .08:
            names_, notes, *say = R.choice(OWN); v = R.choice([.3, .5, 1, 2, 3, 4, 6, 8, 10, 15, 20, 30])
            if any(p["kind"] == "number" and p.get("own") == say for p in ps): continue
            put(dict(kind="number", dim="own", own=say, part=names_, obj=obj, value=v), A(names_), "{n} = %s;" % slider(v, ""), A(notes), R.choice(["", obj, "details"]))
        elif k < .52:
            part = R.choice(parts + [R.choice(SINGLE)]); dim = R.choice(["height", "width", "length", "depth", "thickness", "thickness", "diameter", "radius", "angle", "size", "offset", "reach", "spacing"])
            if dim == "spacing": part = R.choice(PLURAL)
            d = DIMS[dim]; v = number(dim)
            word = R.choice(d[0]) if R.random() < .3 else dim
            put(dict(kind="number", dim=dim, part=part, obj=obj, value=v), f"{part} {word}", "{n} = %s;" % slider(v, dim), R.choice(d[1]).format(p="the " + part), R.choice([part, obj, "size", "", "details"]))
        elif k < .68:
            part = R.choice(PLURAL); v = number("count")
            put(dict(kind="number", dim="count", part=part, obj=obj, value=v), R.choice([part, part, part + " count", "number of " + part, part.rstrip("s") + " count"]), "{n} = %s;" % slider(v, "count"), R.choice(DIMS["count"][1]).format(p=part), R.choice([part, obj, "", "details"]))
        elif k < .84:
            part = R.choice(SWITCH)
            put(dict(kind="switch", part=part, obj=obj), R.choice([part, "has " + part, "show " + part, "with " + part, "include " + part, "add " + part]), "{n} = %s;" % R.choice(["true", "false"]), R.choice(["", f"Whether it has {art(part)}", f"Print it with {art(part)}", f"Include the {part}"]), R.choice([part, obj, "options", ""]))
        elif k < .95:
            c = R.choice(list(CHOICE)); o = CHOICE[c].split("|"); R.shuffle(o); o = o[:R.randint(3, 6)]
            put(dict(kind="choice", part=c, options=o, obj=obj), R.choice([c, c, obj + " " + c, "surface " + c]), "{n} = \"%s\"; // [%s]" % (o[0].replace(" ", "_"), ", ".join(f"{x.replace(' ', '_')}:{x.capitalize()}" for x in o)), R.choice(["", f"The {c}", f"Which {c} it has"]), R.choice(["", "look", obj, "options"]))
        else:
            put(dict(kind="text", part="text", obj=obj), R.choice(["label", "text", "message", "name text", "title", "engraving"]), "{n} = \"%s\";" % R.choice(WORDS), R.choice(["What it says", "Words on the front", "", "The text"]), R.choice(["text", "", obj]))
    R.shuffle(ps)
    src = []; last = None
    for p in ps:
        if p["group"] != last: src.append(f"/* [{(p['group'] or 'Parameters').capitalize()}] */"); last = p["group"]
        if p["note"] and R.random() < .8: src.append("// " + p["note"])
        src.append(p["line"])
    return obj, ps, "\n".join(src)
def art(p): return p if p.endswith("s") else ("an " if p[0] in "aeiou" else "a ") + p
def slider(v, dim): return f"{v}; // [{max(0, round(v * .3, 1))}:{1 if dim in ('count', 'angle') else .5}:{v * 3}]" if R.random() < .7 else f"{v}"
def owner(p):
    """How someone names what it belongs to."""
    if p["part"] is None: return R.choice(["it", "it", "it", "the " + p["obj"], "the whole thing", "this"])
    return "the " + p["part"]
def rival(p, ps):
    """Whether the same words could mean another parameter."""
    return any(q is not p and q["kind"] == p["kind"] and q["part"] == p["part"] and ({q.get("dim"), p.get("dim")} & {"size", "diameter", "radius", "width"} and {q.get("dim"), p.get("dim")} <= {"size", "diameter", "radius", "width", "length"} or {q.get("dim"), p.get("dim")} == {"height", "length"} or {q.get("dim"), p.get("dim")} == {"length", "reach"} or {q.get("dim"), p.get("dim")} == {"thickness", "diameter"} or {q.get("dim"), p.get("dim")} == {"thickness", "width"}) for q in ps)
def ask(p):
    """Words that ask for this parameter, and which way it goes."""
    if p["kind"] == "switch":
        w = p["part"]; on = R.random() < .5
        s = R.choice([f"add {art(w)}", f"with {art(w)}", f"I want {art(w)}", f"put the {w} back", f"give it {art(w)}", f"turn on the {w}", f"include the {w}", f"it needs {art(w)}", f"show the {w}", f"switch the {w} on", f"bring back the {w}", f"yes to the {w}"]) if on else \
            R.choice([f"no {w}", f"without the {w}", f"without {art(w)}", f"remove the {w}", f"take the {w} off", f"lose the {w}", f"I don't need the {w}", f"get rid of the {w}", f"leave out the {w}", f"skip the {w}", f"turn off the {w}", f"hide the {w}", f"it doesn't need {art(w)}", f"drop the {w}", f"take away the {w}", f"I don't want {art(w)}"])
        return s, 0 if on else 1
    if p["kind"] == "choice":
        i = R.randrange(len(p["options"])); o = p["options"][i]; c = p["part"]
        return R.choice([f"make it {o}", f"{o} please", f"use {o}", f"use the {o} {c}", f"change the {c} to {o}", f"switch to {o}", f"I prefer {o}", f"{c} {o}", f"I'd like it {o}", f"try {o}", f"{o} {c}", f"can it be {o}", f"set the {c} to {o}", f"go for {o}", f"{o} instead", f"how about {o}", f"I want the {o} one"] + ([f"change the {R.choice([x for x in p['options'] if x != o])} to {o}", f"{o} instead of {R.choice([x for x in p['options'] if x != o])}", f"{o} rather than {R.choice([x for x in p['options'] if x != o])}", f"{o} {R.choice(['sides', 'surface', 'look', 'outside'])}"] if len(p["options"]) > 1 else [])), ("option", i)
    if p["kind"] == "text":
        t = R.choice(WORDS); q = R.choice(['"%s"', "“%s”", "%s"]) % t
        return R.choice([f"change the text to {q}", f"make it say {q}", f"write {q}", f"it should say {q}", f"it should read {q}", f"set the text to {q}", f"put {q} on it", f"the words should be {q}", f"write {q} instead", f"change the label to {q}", f"I want it to say {q}"]), None
    if p["dim"] == "own":
        up, down, to = p["own"]; way = R.randrange(3); name = plain(p["name"])
        if way == 2: return R.choice([A(to).format(v=R.choice([.2, .4, 1, 2, 5, 12, 25, 40])), f"set the {name} to {R.randint(1, 40)}", f"{name} {R.randint(1, 40)}"]), 2
        return R.choice([A(up if way == 0 else down)] * 4 + [f"{'more' if way == 0 else 'less'} {name}", f"{'increase' if way == 0 else 'reduce'} the {name}", f"{'increase' if way == 0 else 'reduce'} the {name} by {R.randint(1, 9)}"]), way
    d = DIMS[p["dim"]]; own = owner(p); v = number(p["dim"]); k = R.random()
    u = "" if p["dim"] == "count" else R.choice(["", " mm", "mm", " millimetres", " mm"]) if p["dim"] != "angle" else R.choice([" degrees", "", "°"])
    if R.random() < .06 and p["dim"] not in ("count", "angle"): u = R.choice([" cm", " centimetres", " inches"]); v = R.randint(1, 20)
    if p["dim"] == "count":
        w = p["part"]; one = w.rstrip("s")
        if k < .35: return R.choice([f"{said(v)} {w}", f"make it {said(v)} {w}", f"use {said(v)} {w}", f"I need {said(v)} {w}", f"give it {said(v)} {w}", f"set the number of {w} to {v}", f"{w} {v}", f"it should have {said(v)} {w}", f"{said(v)} {w} instead", f"change to {said(v)} {w}", f"with {said(v)} {w}"]), 2
        n = said(R.randint(1, 5)); up = R.random() < .5
        if k < .65: return (R.choice([f"{n} more {w}", f"add {n} {w}", f"add {n} more {w}", f"one more {one}", f"another {one}", f"add another {one}", f"{n} extra {w}", f"add one {one}"]) if up else R.choice([f"{n} fewer {w}", f"{n} {w} less", f"remove {n} {w}", f"one {one} less", f"take away {n} {w}", f"take out one {one}"])), 0 if up else 1
        return (R.choice([f"more {w}", f"make more {w}", f"add more {w}", f"it needs more {w}", f"too few {w}", f"I want more {w}", f"there should be more {w}", f"not enough {w}", f"double the {w}", f"twice as many {w}"]) if up else R.choice([f"fewer {w}", f"less {w}", f"too many {w}", f"not so many {w}", f"half the {w}", f"half as many {w}", f"reduce the {w}", f"no {w}"])), 0 if up else 1
    if d[5] and p["dim"] != "angle" and R.random() < .05:
        x = A(d[5]).split()[-1]; f = R.choice(["half an inch", "an inch", "a centimetre", "half a centimetre", "a millimetre", "two inches"]); me = R.choice([f"make {own}", own if own not in ("it", "this") else "it should be"])
        return (f"{me} {f} {x}", 2) if R.random() < .6 else (lambda up: (f"{me} {f} {A(d[2 if up else 3]).split()[0]}", 0 if up else 1))(R.random() < .5)
    if p["dim"] in ("length", "height") and R.random() < .25:
        up = R.random() < .5; to = R.choice(["extend", "lengthen", "stretch"] if up else ["shorten", "cut"]) if p["dim"] == "length" else R.choice(["raise", "heighten"] if up else ["lower", "cut"])
        x = own if own not in ("it", "this") else "it"; return (f"{to} {x} to {v}{u}", 2) if R.random() < .6 else (f"{to} {x} by {R.choice([1, 2, 5, 10])}{u}", 0 if up else 1)
    if p["part"] in ("text", "letter", "label") and p["dim"] in ("height", "size") and R.random() < .5:
        up = R.random() < .5; return R.choice(["{c} letters", "{c} text", "make the text {c}", "the letters should be {c}", "{c} writing"]).format(c="bigger" if up else "smaller"), 0 if up else 1
    noun = A(d[4]); adj = A(d[5]) if d[5] else ""; of = noun if p["part"] is None else R.choice([f"{p['part']} {noun}", f"{noun} of the {p['part']}"])
    be = "are" if p["part"] and p["part"].endswith("s") else "is"; named = own not in ("it", "this")
    if p["dim"] == "spacing": noun = "spacing"
    if k < .4:
        s = [f"set the {of} to {v}{u}", f"make the {of} {v}{u}", f"{of} {v}{u}", f"change the {of} to {v}{u}", f"the {of} should be {v}{u}", f"I need {v}{u} of {of}" if p["part"] else f"{noun} should be {v}{u}", f"{of} to {v}{u}", f"the {of} is {v}{u}"]
        if adj and p["dim"] != "angle": s += [f"make {own} {v}{u} {adj}"] * 3 + [f"{own if named else 'make it'} {v}{u} {adj}", f"{own} should be {v}{u} {adj}", f"{v}{u} {adj}" if p["part"] is None else f"{p['part']} {v}{u} {adj}", f"{own} {'have' if be == 'are' else 'has'} to be {v}{u} {adj}"]
        if p["dim"] in ("thickness", "diameter", "angle", "size") and (p["part"] or p["dim"] == "size"): s += [f"make {own} {v}{u}", f"{p['part'] or 'make it'} {v}{u}", f"a {v}{u} {p['part'] or p['obj']}", f"{own} should be {v}{u}"]
        return R.choice(s), 2
    up = R.random() < .5; c = A(d[2 if up else 3]); w = R.choice([1, 2, 3, 5, 10, 15, 0.5]); per = R.choice([5, 10, 15, 20, 25, 30, 50])
    more, less = ("increase|raise", "reduce|decrease|lower|cut")
    if c in ("raise", "extend", "enlarge", "shrink"): return f"{c} {own}{R.choice(['', f' by {w}{u}', ' a bit', f' by {per} percent'])}", 0 if up else 1
    if c.startswith(("tilt", "lean", "stick", "reach")): return R.choice([f"{c.split()[0]} {own} {' '.join(c.split()[1:])}", f"{own} should {c}", f"make {own} {c}"]), 0 if up else 1
    if c == "more space between" or c == "less space between": return f"{c} {own}", 0 if up else 1
    s = [f"make {own} {c}"] * 4 + [f"{c} {own if named else ''}", f"{own} should be {c}", f"{own} {be} too {A(d[3 if up else 2]).split()[0]}" if not A(d[3]).startswith("less") else f"make {own} {c}", f"make {own} {w}{u} {c}", f"make {own} {per}% {c}", f"{own} {w}{u} {c}", f"{c} {p['part'] or ''}", f"a {c} {p['part'] or p['obj']}", f"I want {own} {c}", f"make {own} a bit {c}", f"make {own} much {c}", f"slightly {c} {p['part'] or ''}", f"{own} could be {c}", f"{own} {be} not {adj or c} enough" if up and adj and p["dim"] not in ("angle",) else f"{own} needs to be {c}",
         f"{A(more if up else less)} the {of}", f"{A(more if up else less)} the {of} by {w}{u}", f"{A(more if up else less)} the {of} by {per} percent", f"{'more' if up else 'less'} {of}", f"{w}{u} {'more' if up else 'less'} {of}", f"{of} {'plus' if up else 'minus'} {w}{u}" if not up else f"add {w}{u} to the {of}", f"{'double' if up else 'halve'} the {of}", f"{'twice' if up else 'half'} the {of}"]
    if adj and p["dim"] != "angle": s += [f"{'twice' if up else 'half'} as {adj}" if p["part"] is None else f"make {own} {'twice' if up else 'half'} as {adj}", f"{own} {be} too {adj}" if not up else f"make {own} {c}"]
    return R.choice(s), 0 if up else 1

GENERAL = "undo|undo that|put it back|go back|revert the last change|redo|hello|hi there|thanks|thank you, that's great|perfect|looks good|stop|never mind|help|what can you do?|who made you?|show me the inside|zoom in|turn it around|look from the top|show the parts|open the settings|put it on my table|show it in my room|export it|share it|send it to my printer|save it|rename it to {t}|delete this|start again|make a new one|make another version|open my last project|use a better model|switch to dark mode|why did you do that?|I don't like it|this looks wrong|it looks strange|try something else|surprise me|make it nicer|make it prettier|make it more elegant|make it stronger|make it lighter|make it more stable|improve it|fix it|it broke when I printed it|the print failed|how long does it take to print?|how much filament does it need?|will it need supports?|what does it weigh?|is it food safe?|which material should I use?|how do I assemble it?|does it fit on my printer?|can I print it in one piece?|split it in two for printing|make it fit on a small printer|make it hold {n} kg|make it for outside|make it waterproof|turn it upside down|flip it|mirror it|rotate it {n} degrees|move it to the left|centre it|copy it|make two of them|make a set of {n}|combine them|hollow it out|make it solid|cut it in half|make it see-through|make it look old|make it look like {o}|turn it into {o}|make {o} instead|add {o}|design {o}|I need {o} as well|put {o} next to it|make it match {o}|make it bigger|make it smaller|bigger|smaller|make everything bigger|scale it by {n} percent|make everything thicker|make the parts fit together better|check it for mistakes|what did you change?|explain how it works|yes|no|ok|sure|the other one|like before|same as last time|make it round|make it square|make it blue|paint it {c}|make it wooden|make it golden|change the colour|different colours for each part|use the metric system|convert it to inches|what are the sizes?|list the parameters|which sizes can I change?|make it customisable|add a parameter for the corners|{n}|{n} mm|a|hmm|let me think|wait".split("|")
ON_PART = "make the {p} round|make the {p} square|make the {p} {c}|paint the {p} {c}|make the {p} wooden|move the {p} up|move the {p} to the left|move the {p} {n} mm to the right|put the {p} on the other side|add {o} to the {p}|add another {p}|add a second {p} on the other side|add a {q} to the {p}|add a {q} under the {p}|add a {q}|put a {q} on top|cut a {q} into the {p}|remove the {p}|take the {p} away|delete the {p}|replace the {p} with a {q}|swap the {p} and the {q}|make the {p} curved|make the {p} wavy|make the {p} hollow|make the {p} solid|bend the {p}|twist the {p}|rotate the {p}|turn the {p} around|make the {p} stronger|make the {p} look better|make the {p} more elegant|make the {p} removable|make the {p} slide|make the {p} fold|join the {p} to the {q}|the {p} does not touch the {q}|the {p} is in the wrong place|the {p} is floating|the {p} looks strange|the {p} runs into the {q}|align the {p} with the {q}|make the {p} the same as the {q}|make the {p} match the {q}|round the edges of the {p}|chamfer the {p}|write {t} on the {p}|engrave the {p}|put a pattern on the {p}|make holes in the {p}|make the {p} fit a {n} mm pipe|make the {p} look like {o}|what is the {p} for?|what does the {p} do?|how {a} is the {p}?|what's the {d} of the {p}?|how many {ps} are there?|is the {p} {a} enough?|is the {p} too thin?|why is the {p} so {a}?|does the {p} need supports?|can the {p} be printed separately?|should the {p} be {b}?|do I need the {p}?|what happens if I make the {p} {b}?|would {b} be better for the {p}?|show me the {p}|hide the {p}|zoom in on the {p}|select the {p}|look at the {p} from below|only the left {p} {b}|make one {p} {b} than the others|make every second {p} {b}|make the {p} {b} at one end|make the {p} {b} towards the top|print the {p} on its own".split("|")
COLS = CHOICE["color"]; ADJ = "tall|wide|long|deep|thick|big"; CMP = "taller|wider|longer|deeper|thicker|bigger|smaller|thinner|shorter|narrower"
def fill(t, ps):
    parts = [p["part"] for p in ps if p["kind"] in ("number", "switch") and p["part"]] or ["lid"]
    p = R.choice(parts) if R.random() < .75 else R.choice(SINGLE)
    return t.format(p=p, q=R.choice(SINGLE), ps=R.choice(PLURAL), o=art(R.choice(OBJ)), t=R.choice(WORDS), n=R.choice([2, 3, 5, 10, 20, 45, 90]), c=A(COLS), a=A(ADJ), b=A(CMP), d=R.choice(list(DIMS)[:6]))
def fair(words, ps):
    """A made-up "other" request can happen to be what a parameter does."""
    low = words.lower().split()
    for p in ps:
        if p["kind"] == "choice" and any(o in words.lower() for o in p["options"]): return False
        if p["kind"] == "switch" and any(w in low for w in p["part"].split()) and any(w in low for w in ("add", "remove", "take", "delete", "put", "show", "hide", "need", "cut", "make")): return False
        if p["kind"] == "text" and any(w in low for w in ("write", "text", "engrave")): return False
        if p["kind"] == "number" and p["part"] is None and p["dim"] in ("size", "diameter", "width", "height", "length", "thickness") and words.lower().split("it ")[-1] in ("bigger", "smaller"): return False
        if p["kind"] == "number" and p["dim"] in ("angle", "offset") and any(w in low for w in ("rotate", "turn", "move", "bend")): return False
        if p["kind"] == "number" and p["dim"] == "count" and low[:1] in (["add"], ["remove"]) and p["part"].rstrip("s") in words: return False
        if p["kind"] == "number" and p["dim"] == "radius" and "round" in low: return False
    return True
def speak(s):
    s = " ".join(s.split())
    if R.random() < .6:
        pre = R.choice(PRE); end = R.choice(END)
        if pre in ("I want ", "I'd like ") and s.split()[0] in ("make", "set", "add", "change", "use", "remove", "reduce", "increase"): pre += "to " if pre != "I want to " else ""
        if pre in ("can you ", "could you ", "let's ") and s.split()[0] not in ("make", "set", "add", "change", "use", "remove", "reduce", "increase", "take", "turn", "raise", "double", "write", "show", "put", "give", "move", "paint", "rotate"): pre = ""
        s = pre + s + (end if s.split()[-1] not in ("bit",) else "")
        if pre in ("can you ", "could you ") and R.random() < .7: s += "?"
    r = R.random()
    return s.capitalize() if r < .25 else s + "." if r < .32 else s
FOLLOW = {0: "more|a bit more|even more|a little more|not enough|more still|again|bigger|too little|no, more|keep going|still too small|a touch more", 1: "less|a bit less|too much|that's too much|not that much|no, less|smaller|a little less|still too big|that is a bit much"}

def rows(n):
    """(source, context, words, [(parameter place or None, way)])"""
    out = []
    while len(out) < n:
        obj, ps, src = model(); k = R.random(); context = ""
        def one():
            for _ in range(20):
                p = R.choice(ps)
                if rival(p, ps): continue
                w, way = ask(p); w = " ".join(w.split())
                if p["kind"] == "number" and p["part"] is None and p["dim"] in ("height", "length") and "shorter" in w and any(q["kind"] == "number" and q["part"] is None and q["dim"] in ("height", "length") and q is not p for q in ps): continue
                if p["kind"] == "number" and p["dim"] == "own" and (any(q["kind"] == "number" and q is not p and (q["dim"] == "own" and q["own"][0].split("|")[0].split()[0] == p["own"][0].split("|")[0].split()[0]) for q in ps) or "text" in p["part"] and any(q["part"] in ("text", "letter", "label") for q in ps if q["kind"] == "number")): continue
                return w, (p, way)
            return None
        distract = R.random()
        if distract < .12: context = f"Changed last: {plain(R.choice(ps)['name'])}."
        elif distract < .2: context = f"Selected: {R.choice(SINGLE).capitalize()}."
        if k < .42:
            a = one()
            if a: out.append((src, context, speak(a[0]), [a[1]]))
        elif k < .58:
            many = [a for a in (one() for _ in range(R.choice([2, 2, 3]))) if a]
            if len({id(a[1][0]) for a in many}) < len(many) or len(many) < 2: continue
            if any(" and " in a[0] for a in many): continue
            whole = R.choice([", ", " and "]).join(a[0] for a in many) if len(many) == 2 else f"{many[0][0]}, {many[1][0]} and {many[2][0]}"
            labels = [a[1] for a in many]
            if R.random() < .15:
                x = fill(R.choice(ON_PART), ps)
                if fair(x, ps) and " and " not in x: whole += R.choice([", ", " and "]) + x; labels.append(None)
            out.append((src, context, speak(whole), labels))
        elif k < .63:
            nums = [p for p in ps if p["kind"] == "number" and p["part"] and p["dim"] not in ("count", "spacing", "own")]
            same = [(a, b) for a in nums for b in nums if a is not b and a["dim"] == b["dim"] and a["part"] != b["part"]]
            if not same: continue
            a, b = R.choice(same); d = DIMS[a["dim"]]; up = R.random() < .5; c = A(d[2 if up else 3])
            if " " in c or c in ("raise", "extend", "enlarge", "shrink"): continue
            if R.random() < .6: out.append((src, context, speak(f"make the {a['part']} and the {b['part']} {c}"), [(a, 3), (b, 0 if up else 1)]))
            else: out.append((src, context, f"make the {a['part']} {c} and the {b['part']} {R.choice(['too', 'as well', 'also'])}", [(a, 0 if up else 1), (b, 3)]))
        elif k < .69:
            p = R.choice(ps); up = R.randrange(2); w = A(FOLLOW[up])
            if p["kind"] == "number": out.append((src, f"Changed last: {plain(p['name'])}.", w, [(p, up)]))
            else: out.append((src, f"Changed last: {plain(p['name'])}.", w, [None]))
            if R.random() < .3: out.append((src, "", w, [None]))
        elif k < .73:
            p = R.choice(ps)
            if p["kind"] != "number" or not p["part"] or p["dim"] in ("count", "spacing", "own"): continue
            w, way = ask(dict(p, part=None, obj="part"))
            if sum(q["kind"] == "number" and q["part"] == p["part"] and q["dim"] == p["dim"] for q in ps) != 1 or rival(p, ps): continue
            out.append((src, f"Selected: {p['part'].capitalize()}.", " ".join(w.replace(" it ", " this ", 1).split()), [(p, way)]))
        elif k < .8:
            # The parameter that was meant is not there.
            a = one()
            if not a or len(ps) < 3: continue
            gone = a[1][0]
            if gone["part"] is None and gone["dim"] in ("size", "diameter", "width", "length", "depth", "height") and any(q["kind"] == "number" and q["part"] is None for q in ps if q is not gone) and gone["dim"] in ("size", "diameter"): continue
            if gone["kind"] == "number" and gone["dim"] == "own" and any(q["kind"] == "number" and q["dim"] in ("radius", "spacing", "angle", "own") or q["part"] in ("text", "letter", "label") for q in ps if q is not gone): continue
            if any(q is not gone and q["part"] == gone["part"] and q["kind"] == "number" and gone["kind"] == "number" and {q["dim"], gone["dim"]} & {"size", "diameter", "radius", "reach"} for q in ps): continue
            if any(q["kind"] == "switch" and q["part"] in a[0] for q in ps if q is not gone): continue
            lines = [l for l in src.split("\n") if l != gone["line"] and l != "// " + (gone["note"] or "-")]
            out.append(("\n".join(lines), context, speak(a[0]), [None]))
        else:
            w = fill(R.choice(GENERAL if R.random() < .4 else ON_PART), ps)
            counts = [p for p in ps if p["kind"] == "number" and p["dim"] == "count"]
            if counts and R.random() < .15:
                q = R.choice(counts)["part"]; m = R.randint(2, 20)
                w = R.choice([f"make a matching one with {m} {q}", f"make another {obj} with {m} {q}", f"design a second {obj} with {m} {q}", f"make a smaller {obj} with {m} {q} to go with it", f"add a row of {m} {q} on the back", f"move the {q} closer to the edge", f"make every second one of the {q} smaller", f"what if there were {m} {q}?", f"are {m} {q} enough?", f"why {m} {q}?", f"number the {q}", f"make the {q} square", f"I need one {obj} with {m} {q} and one with {m + 2}"])
            elif R.random() < .04: w = R.choice([f"make a matching {obj}", f"make a second {obj}", f"another {obj} like this", f"make a smaller {obj} to go with it", f"a lid for the {obj}", f"put the {obj} on a stand"])
            if fair(w, ps): out.append((src, context, speak(w) if R.random() < .5 else w, [None]))
    return out[:n]
def plain(name):
    s = ""
    for c in name: s += " " if c == "_" else (" " + c.lower() if c.isupper() else c)
    return s
def questions(n, most=9):
    """Ready to train on: (question and text, options, place of the right one)."""
    rs = rows(n)
    r = subprocess.run([BIN], input="\n".join(json.dumps(dict(source=s, context=c, words=w)) for s, c, w, _ in rs) + "\n", capture_output=True, text=True, check=True)
    out = []; lost = 0
    for (src, c, w, labels), line in zip(rs, r.stdout.splitlines()):
        q = json.loads(line)
        if q is None or len(q["clauses"]) != len(labels): lost += 1; continue
        ts = q["targets"]
        for text, label in zip(q["clauses"], labels):
            right = None
            if label:
                p, way = label
                places = [i for i, t in enumerate(ts) if t["parameter"] == p["name"]]
                if not places: lost += 1; continue
                right = places[way[1]] if isinstance(way, tuple) else places[0]
                if ts[right]["ways"]: out.append((ts[right]["asks"] + " " + text, ts[right]["ways"], len(ts[right]["ways"]) - 1 if way == 3 else way))
            others = [i for i in range(len(ts)) if i != right]; R.shuffle(others)
            # The most alike are the ones to learn from.
            alike = [i for i in others if right is not None and (set(ts[i]["title"].split()) & set(ts[right]["title"].split()))]
            keep = sorted((alike + [i for i in others if i not in alike])[:most - 1] + ([right] if right is not None else []))
            out.append((q["question"] + " " + text, [ts[i]["meaning"] for i in keep] + [q["nothing"]], len(keep) if right is None else keep.index(right)))
    print("adjust: rows", len(out), "lost", lost, flush=True)
    return out
def reader(rows):
    r = subprocess.run([BIN], input="\n".join(json.dumps(x) for x in rows) + "\n", capture_output=True, text=True, check=True)
    return [json.loads(l) for l in r.stdout.splitlines()]
def cases(path=os.path.join(os.path.dirname(os.path.abspath(__file__)), "adjustments.txt")):
    """The requests written by hand."""
    out = []; src = []; name = None; asks = False
    for l in open(path):
        l = l.rstrip("\n")
        if l.startswith("== "): name, src, asks = l[3:], [], False
        elif l == "--": asks = True
        elif name and not asks: src.append(l)
        elif name and "=>" in l:
            words, want = (x.strip() for x in l.rsplit("=>", 1)); c = ""
            m = re.match(r"\((.*?)\) (.*)", words)
            if m: c, words = m.groups()
            either = want.startswith("?"); want = want.lstrip("? ")
            want = None if want == "-" else [re.match(r"(\w+)([=<>])(.*)", x).groups() for x in re.split(r", (?=\w+[=<>])", want)]
            out.append(dict(model=name, source="\n".join(src), context=c, words=words, want=want, either=either))
    return out
def grew(source, name, literal):
    return float(literal) > float(re.search(rf"^{name} = ([-\d.]+)", source, re.M)[1])
def measure(choose, cs, show=False, sure=None):
    """`choose` takes (text, options) pairs and gives likelihoods. Returns counts: right, handed over without need, wrong."""
    qs = reader(cs); first = [(q["question"] + " " + t, [x["meaning"] for x in q["targets"]] + [q["nothing"]]) for q in qs if q for t in q["clauses"]]
    one = iter(choose(first)); picks = []; second = []
    for q in qs:
        for t in (q["clauses"] if q else []):
            p = next(one); i = max(range(len(p)), key=p.__getitem__); ways = [] if i == len(q["targets"]) else q["targets"][i]["ways"]
            picks.append([i, p[i], 0, 1.]); second += [(q["targets"][i]["asks"] + " " + t, ways)] if ways else []
            picks[-1].append(bool(ways))
    two = iter(choose(second)); done = iter(picks); answered = []
    for c, q in zip(cs, qs):
        a = []
        for _ in (q["clauses"] if q else []):
            p = next(done)
            if p.pop(): w = next(two); p[2] = max(range(len(w)), key=w.__getitem__); p[3] = w[p[2]]
            a.append([p[0], int(p[1] * 1000), p[2], int(p[3] * 1000)])
        answered.append(a)
    got = reader([dict(c, answers=a) for c, a in zip(cs, answered)]); tally = dict(right=0, handed=0, wrong=0)
    for c, a, g in zip(cs, answered, got):
        same = g is not None and c["want"] is not None and set(g) == {w[0] for w in c["want"]} and all(g[n] == v if o == "=" else grew(c["source"], n, g[n]) == (o == ">") for n, o, v in c["want"])
        k = "right" if same or (g is None and (c["want"] is None or c["either"])) else "handed" if g is None else "wrong"
        tally[k] += 1
        if show and k != "right": print(k, "|", c["model"], "|", c["context"], c["words"], "| got", g, "want", c["want"], a)
    changes = sum(c["want"] is not None and not c["either"] for c in cs)
    return tally | dict(of=len(cs), changes=changes, made=sum(g is not None for g in got))
def written(cs):
    """The hand-written set as single questions with one right answer, for `decide`."""
    for c, q in zip(cs, reader(cs)):
        if q is None or c["either"] or (len(q["clauses"]) != len(c["want"] or [0])): continue
        for t, w in zip(q["clauses"], c["want"] or [None]):
            options = [x["meaning"] for x in q["targets"]] + [q["nothing"]]; places = [len(options) - 1]
            if w: places = [i for i, x in enumerate(q["targets"]) if x["parameter"] == w[0] and (len(x["ways"]) or w[2].strip('"').lower().replace("_", " ") in x["meaning"].lower())]
            if len(places) != 1: continue
            yield dict(question=q["question"], text=t, options=options, answer=places[0])
            if w and w[1] != "=": yield dict(question=q["targets"][places[0]]["asks"], text=t, options=q["targets"][places[0]]["ways"], answer=int(w[1] == "<"))
if __name__ == "__main__":
    for x in written(cases()): print(json.dumps(x, ensure_ascii=False))
