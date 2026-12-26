"""Training questions about commands to the app and what it can measure, put together from lists.

The app's own reader (core/examples/command.rs) writes the questions the app would ask."""
import json, os, random, re, subprocess, sys
import adjust, data
R = random.Random(23)
BIN = os.environ.get("COMMAND", "../../../core/target/release/examples/command")
A = lambda s: R.choice(s.split("|"))
SAY = {
 "Undo": "undo|undo it|undo that change|undo the last step|undo my last change|take it back|take back the last change|take the last thing back|revert that|revert the last change|reverse that|go back|go back one step|one step back|step back|back to how it was|put it back|put it back the way it was|I preferred it before|it was better before|I liked the old one better|not like that, go back|scrap that change|cancel the last change|cancel that change|forget that change|that was a mistake, undo|that was wrong, take it back|ctrl z|roll it back|restore the previous one|change it back|undo please",
 "Redo": "redo|redo it|redo the last change|redo that change|do it again after all|do that again|bring the change back|put the change back|apply it again|undo the undo|no, I did want that change|I want the change after all|go forward again|one step forward|forward|repeat what I took back|restore what I undid",
 "Parameters": "parameters|show the parameters|open the sliders|show me the sliders please|the sliders|let me change the sizes|let me adjust it myself|I want to adjust it by hand|open the sizes|where are the sliders?|where can I set the values?|show what I can change|which sizes can I change?|what can I adjust?|show the numbers I can change|open the controls|let me tweak it|show the options of this model|let me drag the values|take me to the parameters|let me set the dimensions myself",
 "Parts": "parts|show the parts|show me the parts|open the parts|the parts list|show the part list|open the list of parts|what parts are there?|which parts does it have?|show me all the parts|show the tree|open the tree of parts|let me see the components|what are the pieces called?|list its components|take me to the list of parts|see the structure|show how it is put together as a list",
 "Conversation": "conversation|open the conversation|show the chat|open the chat|show me our conversation|show what I said|let me read what you wrote|show the messages|show the earlier messages|what did you say before?|scroll back through the chat|show the chat history|let me see your last answers|show me the whole reply|go to the chat|open our messages",
 "Room": "AR|open AR|show it in AR|augmented reality|view in AR|put it in my room|place it in the room|place it on the table|put it on the floor in front of me|see it in my kitchen|show it on my real desk|use the camera|open the camera view|let me see it in the real world|show it at real size in my home|let me walk around it|stand it on my table|see how it looks in the living room|look at it in real life|try it in my room|put this on my shelf with the camera",
 "Projects": "projects|go to my projects|show my projects|back to the projects|open the project list|list of projects|show all my projects|close this project|close it|close this|leave this project|exit|home|go home|home screen|back to the start|main screen|show my models|all my models|let me see everything I made|what have I made so far?|back to the overview|I'm done here, show the list|return to my designs",
 "Settings": "settings|open settings|show the settings|preferences|open the preferences|app settings|go to the settings|my account|open my account|show my account|where are the settings?|I want to sign out|log out|log me out|how do I sign in?|show the licences|change the app's settings|options of the app",
 "Examples": "examples|show examples|show the examples|open the examples|let me see some examples|give me an example to start with|are there any templates?|show templates|what examples are there?|do you have samples?|show me sample models|browse the examples|give me some inspiration|show me ready made models|what can I open?|open the gallery|show me what others look like",
 "Dark": "dark|dark mode|use dark mode|switch to dark mode|turn on dark mode|make the app dark|make the screen dark|dark theme|dark theme please|night mode|turn on night mode|black background|make the background black|the screen is too bright|my eyes hurt, go dark|I want it dark|enable the dark appearance|go dark|turn off light mode",
 "Light": "light mode|use light mode|switch to light mode|turn on light mode|make the app light|light theme|light theme please|day mode|white background|make the background white|turn off dark mode|no more dark mode|make the screen bright|the screen is too dark|I want the bright theme|enable the light appearance|get out of dark mode|leave night mode",
 "System": "use the system appearance|follow the system|follow my phone|match my phone's theme|same theme as my phone|automatic dark mode|light by day and dark at night|let the phone decide between light and dark|switch the theme automatically|use the phone's appearance|appearance automatic|set the theme to automatic|same as the system|go with the iPhone's setting for dark mode",
 "LinesOn": "lines on|turn the lines on|show the lines|show the edges|show edge lines|draw the edges|draw the outlines|turn on the outlines|bring the lines back|I want to see the edges|put the outlines back|edges on|outlines on please|show me the contour lines again|make the edges visible|switch the lines on",
 "LinesOff": "lines off|hide the lines|hide the edges|no edge lines|turn off the edges|turn off the outlines|without the outlines|without lines|remove the black lines|take the lines away|I don't want to see the lines|get rid of the lines on the edges|edges off|outlines off|the lines bother me|stop drawing the edges|switch the lines off|show it without the outlines",
 "GridOn": "grid on|turn the grid on|show the grid|show me the grid|bring the grid back|I want the grid|draw the grid|put the grid back|display the grid|show the floor grid|show the squares on the ground|switch the grid on|turn the floor on|grid please",
 "GridOff": "grid off|turn the grid off|hide the grid please|no grid|remove the grid|take the grid away|without the grid|I don't need the grid|get rid of the grid|hide the floor|hide the squares under it|turn off the floor|switch the grid off|stop showing the grid|the grid bothers me|clear the floor",
 "Open": "open {x}|open the {x}|open my {x}|open {x} please|open the project {x}|go to {x}|go to the {x}|switch to {x}|switch to the {x}|switch to my {x} project|show me {x}|show me the {x}|show me my {x}|back to the {x}|let's go back to {x}|let's continue with the {x}|continue {x}|load {x}|load the {x}|take me to the {x}|I want to work on the {x}|I want to see {x}|bring up the {x}|find my {x}|where is my {x}?|pull up {x}|get me the {x}",
 "Rename": "call it {n}|call this {n}|name it {n}|name this {n}|rename it {n}|rename it to {n}|rename to {n}|rename this to {n}|rename the project to {n}|rename this project {n}|change the name to {n}|change its name to {n}|the name should be {n}|give it the name {n}|it should be called {n}|I want it to be called {n}|let's call it {n}|save it as {n}|set the title to {n}|title it {n}|make the name {n}|this one is called {n}|the project is called {n}",
 "Height": "how tall is {it}?|how tall is {it}|how high is {it}?|height of {it}|what is the height of {it}?|what's the height of {it}|tell me the height of {it}|how many millimetres high is {it}?|how many centimetres tall is {it}?|how tall is {it} now?|how tall did {it} get?|the height of {it} please|do you know how tall {it} is?|how high does {it} reach?",
 "Size": "how big is {it}?|how big is {it}|how large is {it}?|how wide is {it}?|how wide is {it}|how long is {it}?|how deep is {it}?|size of {it}|what is the size of {it}?|what size is {it}?|what's the width of {it}?|what is the length of {it}?|width of {it}|dimensions of {it}|what are the dimensions of {it}?|the measurements of {it}|give me the dimensions of {it}|tell me how big {it} is|how wide and tall is {it}?|how big is {it} now?|how big is {it} in millimetres?|how much space does {it} take?|overall size of {it}|length and width of {it}",
 "Count": "how many parts?|how many parts are there?|how many parts does it have?|how many pieces?|how many pieces are there?|how many pieces does it come in?|is it one piece?|is this a single piece?|number of parts|count the parts|how many separate pieces?|how many bodies is it?|how many things will I have to print?|is it in one piece or several?|how many components does it have?|of how many parts is it made?",
 "Material": "how much plastic does it take?|how much plastic is that?|how much filament?|how much filament does it use?|how much filament will I need?|how many grams?|how many grams is it?|what's the weight?|what is the weight of it?|how heavy is it?|how heavy is this?|weight please|what will it weigh?|how much does it weigh?|its volume|what is the volume?|tell me the volume|how much material does it need?|how much material is in it?|how much PLA does it take?|estimate the filament|how many cubic centimetres is it?|will it be heavy?",
 "Whole": "show all of it|show the whole thing|show everything|show me the whole model|show the entire model|zoom out|zoom all the way out|zoom back out|fit it to the screen|fit the model on the screen|centre the view|reset the view|reset the camera|I can't see it all|make it all visible|I lost it, bring it back into view|see the full model|step back so I see all of it|show the complete thing again|just the model please",
 "Part": "show me the {x}|show the {x}|where is the {x}?|where's the {x}?|which one is the {x}?|zoom in on the {x}|zoom to the {x}|zoom in to the {x}|look at the {x}|let me look at the {x}|let me see the {x}|select the {x}|pick the {x}|highlight the {x}|mark the {x}|find the {x}|go to the {x}|focus on the {x}|closer to the {x}|get closer to the {x}|a close-up of the {x}|I want to see the {x}|show the {x} up close|point to the {x}|take me to the {x}|move closer to the {x}|bigger view of the {x}",
}
VALUE = {
 "height": "how high is the {p} set?|what is the {p} height set to?", "width": "what is the {p} width set to?|what's the {p} width at now?", "length": "what is the {p} length set to?", "depth": "what is the {p} depth set to?",
 "thickness": "how thick is the {p}?|how thick is the {p} now?|what's the thickness of the {p}?|{p} thickness?|what is the {p} thickness?|how many millimetres thick is the {p}?|tell me how thick the {p} is",
 "diameter": "what is the diameter of the {p}?|{p} diameter?|what's the {p} diameter?|which diameter does the {p} have?|how many millimetres across is the {p}?", "radius": "what is the radius of the {p}?|what radius does the {p} have?|{p} radius?",
 "angle": "what is the angle of the {p}?|at what angle is the {p}?|how steep is the {p}?|how far does the {p} lean?|what's the {p} angle?|how many degrees is the {p}?", "spacing": "what is the gap between the {p}?|how far apart are the {p}?|distance between the {p}?|what's the spacing of the {p}?",
 "count": "how many {p} are there?|how many {p}?|how many {p} does it have?|number of {p}?|how many {p} did you make?|how many {p} are on it?|what's the number of {p}?", "size": "what is the {p} size set to?|which size is the {p} set to?", "offset": "how far out is the {p}?|what is the offset of the {p}?", "reach": "how far does the {p} stick out?|what's the reach of the {p}?",
}
# What sounds like a command and is not one. {x} is a part, {o} an object, {j} another project.
OTHER = "make it dark blue|make it light grey|a dark {o}|a light {o}|a {o} with lines|a {o} with a grid|a grid of holes in the {x}|draw a line on the {x}|add lines to the {x}|engrave a grid on the {x}|make the lines deeper|make the {x} darker|paint the {x} black|a white {x}|give it a black base|a night light|a lamp that is off|turn the lamp on|a camera mount|a stand for my camera|a holder for my phone|a model of my room|a shelf for the living room|a table for my kitchen|make a {o}|design a {o}|I need a {o}|a {o}|make a {j}|make it like the {j}|put the {j} next to it|add the {j} to this|combine it with the {j}|copy the {x} from the {j}|as tall as the {j}|hide the {x}|hide everything but the {x}|only show the {x} when printing|remove the {x}|delete the {x}|take the {x} off|open the {x}|close the {x}|lift the {x}|move the {x} back|put the {x} back on|put the {x} on the table side|rename the {x}|rename the {x} to {o}|call the {x} something else|write {n} on the {x}|put {n} on the front|make it say {n}|undo the {x}|undo everything|undo the last three changes|go back to the first version|go back to when it had a {x}|undo that and make it {b}|undo it but keep the {x}|redo the {x}|redo it in another style|do it again with a {x}|start again|delete it|delete this project|delete the {j}|copy this project|duplicate it|share it|export it|print it|send it to my printer|save it as a file|show me how it moves|show me a {o}|show me another style|show it with a {x}|show me the {x} in red|show me the inside|cut it open|look at it from the back|turn it around|rotate it|spin it|where should the {x} go?|where can I buy a {o}?|what is the {x} for?|what does the {x} do?|why is there a {x}?|why is the {x} so big?|how do I print the {x}?|how should I print it?|how long does it take to print?|which way up do I print it?|does it need supports?|is it strong enough?|is the {x} strong enough?|is it tall enough for a {o}?|is it too tall?|is it big enough for my {o}?|will it fit in a {o}?|does it fit on my printer?|how tall should it be?|how big should the {x} be?|how thick should the {x} be?|how tall is a normal {o}?|how big is a {o}?|how much does a {o} weigh?|how much weight can it hold?|how much does it cost?|how much would it cost to print?|how heavy would it be in brass?|how much water fits in it?|how many {o}s fit in it?|how many can I print in a day?|how many {x}s should it have?|how many people can sit on it?|what size {o} fits in it?|what size screws do I need?|what is a {o}?|what is the best thickness?|which material is best?|what colour is it?|what did you change?|what did you do?|what can you do?|what does this mean?|how does it work?|explain the {x}|make it {b}|make it a bit {b}|make the {x} {b}|make it {m} tall|make it {m} mm wide|{b}|a bit {b}|add a {x}|add another {x}|add a {x} and a lid|two more pieces|make it in two parts|split it into {m} parts|join the parts|make it one piece|make the parts fit|number the parts|give the parts names|colour the parts|make it lighter|make it lighter by cutting it away|make it weigh less|use less plastic|make it half the weight|hello|hi|thanks|thank you|great|perfect|ok|yes|no|stop|never mind|help|I don't like it|this looks wrong|it broke|fix it|improve it|surprise me|check it for mistakes|do you like it?|tell me a joke|what's the weather?|call me later|set a timer|play music|open the window|open the lid|open the door of the {o}|close the lid|close the gap|a light switch cover|a picture of my home|an example for school|make an example|a sample box|a projects board|a settings panel for my {o}|how tall is it and make it {b}|how tall is it, and can it be {b}?|show me the {x} and make it {b}|zoom in on the {x} and make it {b}|switch to brass|use another font|use a better model|think harder|answer in German|make the {x} see-through|scale it to fit|make it fit the screen of my phone|make it whole again|fill the gaps|fit a {x} to it|how much {l} does it hold?|how much {l} fits in the {x}?|how much {l} can I put in it?|does it hold {l}?|how many litres is it?|will it hold a litre of {l}?|{c}|{c} please|dark {c}|light {c}|light {c} please|dark {c} please|make it light {c}|make the {x} dark {c}|darker|lighter|a bit darker|darker please|make it a darker colour|make it a lighter colour|the colour is too dark|the colour is too bright".split("|")
NAMES = "Kitchen hook|Garden light|Mum's box|Version 2|Final|Test|Leo's rocket|Bathroom shelf|The big one|Blue bird|Ada|Winter|Box for screws|Lamp 3|Gift for Nina|Prototype|Old workshop|Bike part|Spare|Rocket|Tea time|New holder|Workbench|Tiny house|Sunday project|Number seven|Left side|Hallway|Dragon".split("|")
WHOLE = "it|it|it|it|this|this|the model|the whole model|the whole thing|the {o}|my {o}|everything together"
PRE = ["", "", "", "", "", "", "please ", "can you ", "could you ", "hey, ", "ok, ", "now ", "um, ", "so, ", "and "]
VERBS = "show open go put take turn switch hide undo redo call name rename change make use bring let close zoom select find give tell look remove draw set".split()
def speak(s):
    s = " ".join(s.split()); pre = R.choice(PRE); asks = pre in ("can you ", "could you ") and s.split()[0] in VERBS and not s.startswith("let")
    if pre in ("can you ", "could you ", "please ") and not (s.split()[0] in VERBS and not s.startswith("let")): pre = ""
    s = pre + s
    if asks: s = s.rstrip("?.") + R.choice(["", "?", "?"])
    if R.random() < .12 and s[-1].isalnum(): s += R.choice([" please", " now", " again", " thanks", "."])
    if R.random() < .2: s = s.rstrip("?")
    if R.random() < .06 and len(s) > 8: i = R.randrange(1, len(s) - 1); s = s[:i] + s[i + 1:]
    r = R.random(); return s if r < .55 else s[0].upper() + s[1:] if r < .9 else s.lower()
def title(s): return s[0].upper() + s[1:]
def place():
    """An open model, or none: (source, parts, projects, parameters)."""
    obj, ps, src = adjust.model()
    parts = [title(x) for x in dict.fromkeys([p["part"] for p in ps if p["kind"] == "number" and p.get("dim") not in ("count", "spacing", "own") and p["part"] and R.random() < .6] + R.sample(adjust.SINGLE, R.randint(0, 6)))]
    if R.random() < .15 and parts: x = R.choice(parts); parts += [x + " left", x + " right"]; parts.remove(x)
    if R.random() < .12: parts = []
    projects = [title(R.choice([o, o, o, f"{o} {R.randint(2, 5)}", f"small {o}", f"{o} for {R.choice(['Leo', 'Ada', 'Mum', 'the office', 'school'])}", f"new {o}"])) if R.random() < .85 else R.choice(NAMES) for o in R.sample(adjust.OBJ, R.randint(0, 12))]
    R.shuffle(parts); return obj, ps, src, parts, list(dict.fromkeys(projects))
def about(x):
    """How someone says a name that is in a list."""
    r = R.random(); w = x.split()
    if r < .7 or len(w) == 1: return x.lower()
    if r < .85: return x
    return w[-1].lower() if w[-1].isalpha() and len(w[-1]) > 3 else x.lower()
def rows(n):
    """(what the reader is given, the command or None, the name it is about or None)"""
    out = []; seen = {re.sub(r"[^a-z0-9 ]", "", c["words"].lower()) for c in cases()}
    others = [k for k in SAY if k not in ("Height", "Size", "Part", "Open")]
    while len(out) < n:
        obj, ps, src, parts, projects = place(); r = R.random() * .96; is_open = R.random() < .9; context = ""; name = None
        line = dict(source=src if is_open else "", parts=parts if is_open else [], projects=projects, model=is_open)
        if r < .34:
            k = R.choice(others)
            if not is_open and k not in ("Projects", "Settings", "Examples", "Dark", "Light", "System"): k0, k = k, None
            else: k0 = k
            w = A(SAY[k0]).format(n=R.choice(NAMES + [title(R.choice(adjust.OBJ))]))
            if k == "Count" and len(parts) == 0 and R.random() < .3: continue
        elif r < .43:
            if not projects: continue
            x = R.choice(projects); said = about(x)
            if sum(said.lower() in y.lower() for y in projects + parts) > 1 and said.lower() != x.lower(): continue
            if said.lower() in [y.lower() for y in line["parts"]] or any(said.lower() in y.lower() or y.lower() in said.lower() for y in line["parts"]): continue
            k, name, w = "Open", x, A(SAY["Open"]).format(x=said)
        elif r < .57 and is_open:
            k = R.choice(["Height", "Size", "Size"]); q = A(SAY[k])
            if parts and R.random() < .55:
                x = R.choice(parts); said = about(x)
                if sum(said.lower() in y.lower() for y in parts) > 1 and said.lower() != x.lower(): continue
                name = x; w = q.format(it="the " + said)
                if R.random() < .2: context = f"Selected: {x}."; w = q.format(it=R.choice(["it", "this", "this part", "that"]))
            else:
                w = q.format(it=A(WHOLE).format(o=obj)); name = "The whole model."
                if parts and any(p.lower() in w for p in parts): continue
                if R.random() < .3: w = R.choice(["how tall?", "height?", "height", "its height", "the height please"] if k == "Height" else ["how big?", "size?", "dimensions?", "size", "dimensions please", "its size", "measurements", "its dimensions", "how wide?", "how long?"])
        elif r < .68 and is_open and parts:
            x = R.choice(parts); said = about(x)
            if sum(said.lower() in y.lower() for y in parts + projects) > 1 and said.lower() != x.lower(): continue
            if any(said.lower() in y.lower() for y in projects): continue
            k, name, w = "Part", x, A(SAY["Part"]).format(x=said)
            if any(p["kind"] == "switch" and p["part"] == said.lower() for p in ps): continue
            if R.random() < .12: context = f"Selected: {x}."; w = R.choice(["zoom in on this", "zoom in on it", "get closer to it", "show me this up close", "look at this closely", "a closer look at this"])
        elif r < .77 and is_open:
            nums = [p for p in ps if p["kind"] == "number" and p.get("dim") in VALUE and p["part"] and not adjust.rival(p, ps)]
            if not nums: continue
            p = R.choice(nums); k, name = "Value", p["name"]; w = A(VALUE[p["dim"]]).format(p=p["part"])
            if p["part"].endswith("s"): w = w.replace(" is the", " are the").replace(" does the", " do the")
            if sum(q["kind"] == "number" and q["part"] == p["part"] and q["dim"] == p["dim"] for q in ps) > 1: continue
        elif r < .8 and is_open:
            # The part, the project or the value that is named is not there.
            x = R.choice(adjust.SINGLE)
            if any(x in y.lower() or y.lower() in x for y in parts + projects + [p["part"] or "" for p in ps]): continue
            k, w = None, R.choice([f"how tall is the {x}?", f"how big is the {x}?", f"show me the {x}", f"where is the {x}?", f"how thick is the {x}?", f"zoom in on the {x}"])
            if w.startswith(("how tall", "how big")): continue
        else:
            k = None; q = R.choice(OTHER)
            if R.random() < .35:
                t = data.one(); w = t[1] if t[2] != "q" else None
                if w is None: continue
            elif R.random() < .3 and is_open:
                w = adjust.fill(R.choice(adjust.ON_PART), ps)
                if re.match(r"(show|zoom|select|how|what's|what is the .*of)", w): continue
            elif R.random() < .3 and is_open: w = adjust.ask(R.choice(ps))[0]
            else:
                x = R.choice(parts or adjust.SINGLE).lower(); j = R.choice(projects or ["Vase"]).lower()
                w = q.format(x=x, o=R.choice(adjust.OBJ), j=j, n=R.choice(NAMES), l=A("water|soil|sand|rice|coffee|tea|oil|sugar|flour|salt|paint|milk"), c=A(adjust.COLS), b=A(adjust.CMP), m=R.randint(2, 90))
        said = R.random(); w = speak(w)
        if k in ("Height", "Size", "Part", "Value") and name is None and k != "Value" and k != "Part": continue
        # A bare “undo” has to be learned. Anything longer that was written by hand is not trained on.
        bare = re.sub(r"[^a-z0-9 ]", "", w.lower())
        if k not in ("Open", "Rename") and len(bare.split()) > 2 and bare in seen: continue
        if not context and parts and is_open and said < .1 and k not in ("Height", "Size", "Part") and "it" not in w.lower().split() and "this" not in w.lower().split(): context = f"Selected: {R.choice(parts)}."
        out.append((dict(line, words=w, context=context), k, name))
    return out
def reader(lines):
    r = subprocess.run([BIN], input="\n".join(json.dumps(x) for x in lines) + "\n", capture_output=True, text=True, check=True)
    return [json.loads(l) for l in r.stdout.splitlines()]
def parameter_place(source, name):
    """The options of the values are the parameters in the order they are written."""
    names = re.findall(r"^(\w+) = ", source, re.M); return names.index(name)
def questions(n, most=9):
    """Ready to train on: (question and text, options, place of the right one)."""
    rs = rows(n); out = []; lost = 0
    for (line, k, name), q in zip(rs, reader([r[0] for r in rs])):
        if q is None: lost += 1; continue
        right = next((i for i, o in enumerate(q["options"]) if o["command"] == k), None)
        if k and right is None: lost += 1; continue
        others = [i for i in range(len(q["options"])) if i != right]; R.shuffle(others)
        near = {"Undo": "Redo", "Redo": "Undo", "Dark": "Light System", "Light": "Dark System", "System": "Dark Light", "LinesOn": "LinesOff GridOn", "LinesOff": "LinesOn GridOff", "GridOn": "GridOff LinesOn", "GridOff": "GridOn LinesOff", "Height": "Size Value", "Size": "Height Value Whole", "Count": "Value Parts", "Value": "Size Height Count", "Part": "Parts Open Whole", "Parts": "Part Count Parameters", "Open": "Part Projects", "Projects": "Open Examples", "Whole": "Part Projects", "Material": "Size Value", "Parameters": "Settings Value", "Settings": "Parameters", "Examples": "Projects Parts", "Rename": "Open"}.get(k, "Part Size Undo Rename Dark").split()
        alike = [i for i in others if q["options"][i]["command"] in near]
        keep = sorted(set((alike + [i for i in others if i not in alike])[:R.choice([most, most + 5, 30]) - 1] + ([right] if right is not None else [])))
        out.append((q["question"] + " " + q["text"], [q["options"][i]["meaning"] for i in keep] + [q["nothing"]], len(keep) if right is None else keep.index(right)))
        if right is None or not q["options"][right]["asks"]: continue
        among = q["options"][right]["among"]
        if name is None: at = len(among) - 1
        elif k == "Value": at = parameter_place(line["source"], name)
        else: at = among.index(name)
        out.append((q["options"][right]["asks"] + " " + q["text"], among, at))
    print("commands: rows", len(out), "lost", lost, flush=True)
    return out
LABEL = {"undo": "Undo", "redo": "Redo", "parameters": "Parameters", "parts": "Parts", "conversation": "Conversation", "room": "Room", "projects": "Projects", "settings": "Settings", "examples": "Examples", "dark": "Dark", "light": "Light", "system": "System", "lines on": "LinesOn", "lines off": "LinesOff", "grid on": "GridOn", "grid off": "GridOff", "open": "Open", "rename": "Rename", "height": "Height", "size": "Size", "count": "Count", "material": "Material", "value": "Value", "part": "Part", "whole": "Whole"}
def cases(path=os.path.join(os.path.dirname(os.path.abspath(__file__)), "commands.txt")):
    """The requests written by hand."""
    out = []; place = {}; src = []; asks = False
    for l in open(path):
        l = l.rstrip("\n")
        if l.startswith("== "): place, src, asks = dict(group=l[3:], model=True, parts=[], projects=[]), [], False
        elif not place: continue
        elif l == "--": asks = True; place["source"] = "\n".join(src)
        elif not asks and l.startswith(("parts:", "projects:")): k, v = l.split(":", 1); place[k] = [x.strip() for x in v.split(",") if x.strip()]
        elif not asks and l == "nothing open": place["model"] = False
        elif not asks: src.append(l)
        elif "=>" in l:
            words, want = (x.strip() for x in l.rsplit("=>", 1)); m = re.match(r"\((.*?)\) (.*)", words); c = ""
            if m: c, words = m.groups()
            either = want.startswith("?"); k, _, name = want.lstrip("? ").partition(": ")
            # The open project is not among the others.
            out.append(dict(place, projects=[p for p in place["projects"] if not place["model"] or p != title(place["group"])], context=c, words=words, want=None if k == "-" else [LABEL[k], name or None], either=either))
    return out
def answer(choose, cs):
    """Ask both questions about each request, as the app does. Returns what the core makes of the answers."""
    qs = reader(cs); first = iter(choose([(q["question"] + " " + q["text"], [o["meaning"] for o in q["options"]] + [q["nothing"]]) for q in qs if q])); second = []; found = []
    for q in qs:
        if q is None: found.append(None); continue
        p = next(first); i = max(range(len(p)), key=p.__getitem__); found.append([i, int(p[i] * 1000)])
        if i < len(q["options"]) and q["options"][i]["asks"]: second.append((q["options"][i]["asks"] + " " + q["text"], q["options"][i]["among"])); found[-1].append(None)
    second = iter(choose(second))
    for f in found:
        if f and len(f) == 3: p = next(second); i = max(range(len(p)), key=p.__getitem__); f[2:] = [i, int(p[i] * 1000)]
    return found, reader([dict(c, answer=f or [99, 0]) for c, f in zip(cs, found)])
def measure(choose, cs, show=False):
    """`choose` takes (text, options) pairs and gives likelihoods. Returns counts: right, handed over without need, wrong."""
    found, got = answer(choose, cs); tally = dict(right=0, handed=0, wrong=0)
    for c, f, g in zip(cs, found, got):
        k = "right" if g == c["want"] or g is None and c["either"] else "handed" if g is None else "wrong"
        tally[k] += 1
        if show and k != "right": print(k, "|", c["group"], "|", c["context"], c["words"], "| got", g, "want", c["want"], f)
    return tally | dict(of=len(cs), commands=sum(c["want"] is not None and not c["either"] for c in cs))
def written(cs):
    """The hand-written set as single questions with one right answer, for `decide`."""
    for c, q in zip(cs, reader(cs)):
        if q is None or c["either"]: continue
        options = q["options"]; right = next((i for i, o in enumerate(options) if c["want"] and o["command"] == c["want"][0]), len(options))
        yield dict(question=q["question"], text=q["text"], options=[o["meaning"] for o in options] + [q["nothing"]], answer=right)
        if right == len(options) or not options[right]["asks"]: continue
        among, name = options[right]["among"], c["want"][1]
        at = parameter_place(c["source"], name) if c["want"][0] == "Value" else among.index(name) if name else len(among) - 1
        yield dict(question=options[right]["asks"], text=q["text"], options=among, answer=at)
if __name__ == "__main__":
    if sys.argv[1:] == ["look"]:
        for line, k, name in rows(80): print(k, "|", name, "|", line["context"], line["words"])
    else:
        for x in written(cases()): print(json.dumps(x, ensure_ascii=False))
