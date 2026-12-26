"""Training questions about what the app can do or say by itself, on models and projects put together from lists.

The app's own reader (core/examples/adjust.rs) turns each into the questions the app would ask."""
import json, os, re
import adjust
from adjust import A, ADJ, CMP, DIMS, OBJ, R, SINGLE, WORDS, art, plain, reader

OPEN = {"is_open": True, "has_model": True}; EMPTY = {"is_open": True, "has_model": False}; HOME = {"is_open": False, "has_model": False}
VIEW = "show me|show|open|bring up|open up|let me see|take me to|go to|can I see|I want to see|pull up|display|view"
OFF = "hide|turn off|remove|switch off|get rid of|lose|take away|disable|I don't want|no more|drop"
ON = "show|turn on|switch on|bring back|enable|draw|put back|give me|I want|display"
# What people say for each thing. {v}, {on} and {off} are the lists above.
SAY = {
 "Undo": "I preferred the earlier one|previous version please|the version before this one|go to the previous version|step back|back|back please|put it the way it was|no, as it was|make it how it was before|it looked better before|that made it worse|I changed my mind, back to before|nope, back|get the old version back|I want it like it was|reverse the last change|undo|undo this|undo the last step|undo the last change|undo the last thing you did|take back the last change|take it back|revert|revert it|revert that change|roll it back|roll back the last change|go back a step|one step back|back one step|go back to before|go back to the way it was|put it back|put it back the way it was|restore the previous version|the previous one was better|I liked it better before|it was better before that|cancel the last change|cancel that change|I don't like that change, go back|scrap that change|that's worse, undo it|not that, go back|return to the last version|change it back|wrong, undo|discard that change|forget that change|I want the old one back",
 "Redo": "bring that back|bring it back after all|I want that change after all|actually keep the change I undid|I undid that by accident|undoing was wrong|no, I wanted to keep it, redo|redo this|redo please|redo the last one|redo|redo it|redo the change|redo what I undid|bring back the change I undid|undo was a mistake, bring it back|I undid too much|one step forward|go forward again|step forward|put the undone change back|apply that change again|restore what I just undid|I shouldn't have undone that|do that change again after all|reverse the undo|cancel the undo|the undone one was better, bring it back",
 "ShowModel": "I just want to see the model|only show the model|show me nothing but the model|close the list|close the chat|back to the full model|put the panel away|{v} just the model|{v} only the model|close the panel|close this|close this sheet|close the sliders|close the parts list|close the conversation|hide the parameters panel|get this out of the way|full view of the model|back to the model|return to the model|the model alone please|make room for the model|I only want the model on screen|hide everything but the model|close everything that is open",
 "ShowParameters": "controls|the controls please|sliders please|where can I set the sizes|where do I change the size|I want to adjust it by hand|let me adjust things|what sizes can be changed|where are the controls|can I change the numbers myself|{v} the parameters|{v} the sliders|{v} the controls|{v} the switches|parameters|sliders|the parameters please|where are the sliders|where are the parameters|which sizes can I change|what can I adjust|what can I change here|I want to change the values myself|let me set the sizes by hand|I'd like to move the sliders|list the parameters|show me what I can tweak|parameter panel|let me tweak it",
 "ShowParts": "{v} the part list|list its parts|the part list|every part|{v} a list of every part|which pieces is it built from|a parts overview|{v} the parts|{v} all parts|{v} the parts list|{v} the list of parts|{v} the tree|parts|the parts please|list all parts|which parts does it have|what is it made up of|what parts are there|what's it built from|parts panel|where is the list of parts|show me every part|{v} the pieces it is made of|a list of its components",
 "ShowConversation": "{v} the conversation|{v} the chat|{v} our chat|{v} the messages|{v} the history|{v} what I said before|conversation|chat|chat history|what did you say|what did you say before|what did I say first|scroll up in our chat|read our conversation again|earlier messages|{v} your last message|I want to read your reply again|where is our conversation",
 "ShowRoom": "{v} it in augmented reality|{v} it on my wall|{v} it on my desk|I want to see it on my shelf|how would it look on my desk|how would that look in my hallway|I'd like to see it on the floor here|let me look at it in my room|look at it in real size|hang it on my wall with the camera|stand it next to me|AR please|AR view|camera|{v} it in AR|AR mode|augmented reality|start AR|{v} it in my room|{v} it in the room|{v} it in real life|{v} it through the camera|put it on my desk|put it on the floor|put it on the table in front of me|place it in the room|stand it in my kitchen|set it down here with the camera|see it at real size in my room|what would it look like in my living room|how does it look on my shelf|project it into the room|try it out in my room|see it in the real world|use the camera to place it",
 "ShowProjects": "go to my projects|return to my projects|take me home|start page|done with this one, back to the list|{v} the overview|{v} my projects|{v} the project list|{v} the list of projects|{v} all projects|projects|my projects|home|home screen|back to the start|back to the list|go back to the overview|close the project|close this project|leave this project|exit this project|I'm finished here|what else have I made|{v} everything I have made|{v} my other models|all my models",
 "ShowExamples": "{v} the examples|{v} an example|{v} examples|examples|some examples please|are there examples|what examples are there|I'd like to start from an example|sample models|{v} the samples|ready made models|{v} something finished that I can change|do you have a template|templates|{v} what others look like",
 "ShowSettings": "how do I sign out|where can I sign in|I want to log out|{v} the licence texts|who am I signed in as|app settings please|{v} the settings|{v} settings|settings|{v} my account|account settings|{v} the preferences|app preferences|options|where are the settings|sign out|log out|I want to sign in|where do I log in|log in|{v} the licences|which account am I using|how do I change my account|{v} the app's options|configure the app",
 "LightAppearance": "I want a white screen|a white app|can the app be white|the app should be bright|bright screen please|make the background white|give me the light look|light mode|light theme|{on} light mode|switch to light mode|use light mode|make the app light|make the screen light|white background|a white background for the app|bright mode|I prefer the light theme|it's too dark, use light mode|the app is too dark|turn dark mode off|no dark mode|stop using dark mode|light appearance|set the theme to light|change to the light theme",
 "DarkAppearance": "I want a black screen|a black app|can the app be black|the app should be dark|make the background black|give me the dark look|it's night, make the screen dark|easier on my eyes please, dark|dark theme|{on} dark mode|switch to dark mode|use dark mode|make the app dark|make the screen dark|dark background|a black background for the app|night mode|I prefer dark mode|the screen is too bright|it hurts my eyes, go dark|this app is too bright|turn light mode off|no light mode|dark appearance|set the theme to dark|change to the dark theme|dark mode please",
 "SystemAppearance": "follow the system|use the phone's theme|do what the phone does for dark mode|whatever my phone is set to|system theme|system appearance please|keep it like the phone|use the system appearance|follow the phone|follow my phone's setting|same as my phone|automatic light and dark|switch between light and dark by itself|use the system setting for dark mode|light in the day and dark at night|let the phone decide|appearance automatic|match the system|default appearance|use the same theme as my phone|theme like the rest of my phone",
 "LinesOn": "{on} the lines|{on} the edge lines|{on} the outlines|{on} the edges|lines on|edges on|outlines on|{on} the lines on the edges|draw the edges|I can't see the edges|make the edges visible|the lines are gone, bring them back|outline the model|with lines please|I liked it with the lines",
 "LinesOff": "{off} the lines|{off} the edge lines|{off} the outlines|{off} the black lines|{off} the dark lines|{off} the lines on the edges|lines off|outlines off|edges off|no lines|no edge lines|no lines on the model|don't draw the edges|without lines|without outlines|show it without the lines|I don't like the lines on it|the lines bother me",
 "GridOn": "{on} the grid|{on} the ground grid|{on} the floor grid|{on} the grid lines on the floor|grid on|with the grid|draw the grid|bring the grid back|I miss the grid|add the grid back|I want the squares on the floor back|the grid is gone, put it back|show the ground",
 "GridOff": "{off} the grid|{off} the ground grid|{off} the floor grid|{off} the grid under it|{off} the squares on the floor|grid off|no grid|no grid please|without the grid|show it without the grid|the grid bothers me|don't draw the grid|a clean background without the grid|I don't like the grid|{off} the lines on the floor",
 "SayHeight": "how high does it reach|how tall is all of it|how high up does it go|how tall is it from the floor|total height|how tall is the {o} altogether|from bottom to top, how much is it|how tall is it|how tall is the {o}|how high is it|how high is the {o}|what's its height|what is the total height|the height please|height?|overall height|tell me the height|how tall is the whole thing|how tall is this|how much height does it need|how tall did it get|height of the whole model",
 "SayWidth": "how wide is it|how wide is the {o}|how wide is this|what's its width|what is the total width|width?|overall width|tell me the width|how broad is it|how wide is the whole thing|how much space does it take from side to side|width of the whole model",
 "SayDepth": "how deep is it|how deep is the {o}|what's its depth|what is the total depth|depth?|overall depth|tell me the depth|how far does it go back|how deep is the whole thing|how far does it stick out|front to back, how much is it|depth of the whole model",
 "SaySize": "what are its dimensions|what are the measurements|measurements|the measurements|dimensions?|how many millimetres is it each way|tell me how big it is|how big is it in total|how big is it|how big is the {o}|how large is it|what size is it|what's the size|what is its size|dimensions|the dimensions please|tell me the dimensions|what does it measure|how big is it now|overall size|outer size|how much space does it take up|size of the whole thing|give me its measurements|bounding box|how big did it turn out|width, depth and height please",
 "SayPieces": "can it come apart|does it come in pieces|is it one part or more|is it a single piece|one piece or two|how many things would I be holding|how many bits is it|how many pieces is it|how many pieces is it made of when I pick it up|is it in one piece|is it all connected|is everything attached|how many separate pieces|how many bodies does it have|does it fall apart|is it a single solid|how many objects is it|how many loose parts|are there separate pieces|is it one solid piece|number of pieces|will I get one piece or several",
 "SayVolume": "how many cubic centimetres|how much is that in grams|cubic centimetres|its volume in cm3|how many cm3 is it|what would it weigh printed|how many grams|how much PLA|what does it weigh printed in plastic|how much material goes into it|what's the volume|volume of it|how much volume does it have|how much material does it take|how much material will I need|how much plastic is in it|how much filament does it need|how much filament will I need|how many grams is it|what's the weight|what will it weigh|how heavy is it|how heavy is the {o}|how much does it weigh in plastic|weight?|how much PLA does it take|how much resin do I need|how many grams of plastic",
}
VALUE = "how much {n} does it have|how much {n} is there|what {n} did you use|what's the {n} at the moment|what is the {n}|what's the {n}|what's the {n} now|how much is the {n}|tell me the {n}|the {n}?|{n}?|what is the {n} set to|which {n} does it have|what {n} is it|current {n}|what {n} do we have|how big is the {n}"
PART = "which is the {p}|which bit is the {p}|which piece is the {p}|what part is the {p}|show me which one is the {p}|let me see the {p}|look at the {p}|where is the {p}|where's the {p}|{v} the {p}|{v} me the {p}|which one is the {p}|which part is the {p}|point at the {p}|point out the {p}|highlight the {p}|select the {p}|find the {p}|mark the {p}|pick the {p}|the {p}, which one is that|I can't find the {p}|I'm looking for the {p}|what does the {p} look like in here|is this the {p}|focus on the {p}|where can I see the {p}|where did the {p} go"
PROJECT = "take me to the {n}|bring me to the {n}|I want to work on the {n}|work on the {n}|go back to working on the {n}|next, the {n}|the {n} project please|I want the {n} project|change to the {n} project|open {n}|open the {n}|open my {n}|open the {n} project|open the project {n}|go to {n}|go to the {n}|switch to {n}|switch to the {n}|load {n}|load the {n} project|continue with the {n}|continue {n}|back to the {n} project|take me to my {n}|I want to go on with the {n}|let's work on the {n} again|{n} project|where is my {n}|find my {n}|show me the {n} project|can you open the {n}|I'd like to open {n}|resume the {n}"
# The same words, for something the assistant has to do.
OTHER = """make it dark|make it light|make it lighter|make it darker|make it {c}|paint the {p} black|a dark {o}|a light {o}|a black {o}|a white {o} please|make the {p} dark|make the {p} white|use darker colours|a lighter colour|a brighter colour|light colours please|make it glow in the dark|make a light for the {p}|put a light in it|add a light|turn it into a lamp
add lines on the {p}|draw a line around the {p}|put lines on it|engrave lines into the {p}|add a grid to the {p}|a grid of holes|a grid of {k} by {m}|cut a grid into the {p}|make a grid pattern|make the lines thicker|remove the lines from the {p}|round the edges|sharper edges|smooth the edges|make the edges softer|chamfer the edges|remove the edge of the {p}
open the {p}|open the {p} further|close the {p}|the {p} should open|make the {p} open and close|make an opening in the {p}|an open {o}|close the hole|close the gap|hide the {p}|remove the {p}|take the {p} off|show it without the {p}|make the {p} invisible|only the {p}|delete the {p}|split it into parts|split the {p} off|make the {p} a separate part|separate the {p} from the {q}|add another part|make a part that fits on the {p}|print the parts separately|join all parts
undo the {p}|undo the {p} and keep the rest|go back to the first version|undo everything|undo the last three changes|go back to {n} mm|put the old {p} back|bring the {p} back|put the {p} back on|redo the {p}|redo the {p} from scratch|redo the whole thing|do it again but {b}|do the same on the other side|change it back to {c}|back to round corners|undo it and make it {b}|undo and add a {p}
how strong is it|how much weight can it hold|how much can the {p} carry|how much does it cost to print|how long does it take to print|how much water fits in|how much does it hold|how many can I print at once|how big can it get|how tall should it be|how tall would be better|how thick should the {p} be|is the {p} thick enough|is it too tall|is it too heavy|is the {p} strong enough|what size should I print it|what size {q} fits in it|will it fit in my bag|how wide does it need to be for a {o}|is it big enough for {o}|does it fit on my printer|why is it so big|why is it so heavy|why is it so {a}|why is the {p} so {a}|how can I make it lighter|how do I make the {p} {b}|how far is the {p} from the {q}|how do the {p} and the {q} fit together|what is the {p} for|what does the {p} do|do I need the {p}|which {p} would you choose|what material is best|what colour is it|what colour would you choose|can it be one piece|make it one piece|make it in two pieces|how did you make the {p}|explain the {p}
how much weight will it bear|how much weight does the {p} take|how many kilos can it hold|how heavy can the thing on it be|what load can it carry|how much can I put on it|what is the maximum weight|a lighter {p}|lighter please|a lighter version|lighter colours|a darker {p}|darker|brighter|light from above|light it up|light up the {p}|turn the lights on|switch the light on|switch the {p} on|turn the {p} off|with a light inside|cut it in half|cut the {p} open|cut a window in it|open it up|slice it|look inside|open the back|make the {p} close|close it off|close the top|separate them|make them separate|make each part its own piece|take it apart|glue the pieces together|connect the pieces|throw this project away|remove this project|get rid of this project|duplicate this project|empty the project|where can I buy a {p}|where should the {p} go|where do the screws go|which {p} is better|which way does the {p} go|list the materials|list the tools I need|a list of screws|tell me about the {p}|tell me more|tell me how to build it|settings for printing|print settings|what settings should I use|show me how to print it|show me how to put it together|show me how it looks in {c}|show me a {o}|show me another {o}|see if it fits|see if the {p} is right|chat with me|let's talk about the {p}|what did I do wrong
make it {b}|make the {p} {b}|a {b} {p}|a bit {b}|too {a}|not {a} enough|the {p} is too {a}|set the height to {n}|height {n}|{n} mm {a}|make it {n} mm {a}|make it weigh less|use less material|less plastic|make it hollow|heavier please|double the size|half the size|scale it up|{n} percent bigger|fit it to {n} mm|make it fit my desk|make it for my living room|make it stand on the table|make it hang on the wall|put it on a stand|put it on wheels|put it on a base
make {o}|make {o} for my room|design {o}|I want {o}|I need {o} for my desk|{o}|a new {o}|{o} please|another {o}|make another {o}|make one like my {j}|make it like the {j}|copy the {p} from the {j}|a {o} that matches my {j}|make a {j} for my phone|a bigger {j}|a new {j}|combine it with the {j}|make a second {j}|start a new project|new project|start over|make a new model|make me an example {o}|make an example|give me an example of {o}|show me how to use it|show me how the {p} works|show me a different {p}|show me some ideas|show me what it looks like in red|show me a {b} one|show me three versions|show me the inside|show me the back|show it from above|look from below|zoom in|zoom in on the {p}|turn it around|rotate it|spin it
rename it|rename this project|call it {t}|rename it to {t}|delete this project|delete the {j}|copy this project|save it|save|share it|export it|export it as STL|send it to my printer|print it|send it to {t}|download it|take a picture|use a better model|think harder|use GPT|use OpenSCAD|make it an exact model|change the language|speak French|buy credits|how much credit do I have
hello|hi|thanks|thank you|great|perfect|nice|ok|yes|no|yes please|no thanks|sure|maybe|stop|wait|help|what can you do|how does this app work|who are you|I don't understand|what now|what do you think|do you like it|is it good|is it finished|are you sure|fix it|it looks wrong|the {p} looks wrong|the {p} is floating|the {p} is missing|the {p} is in the wrong place|try again|surprise me|make it nicer|make it better|something else|what is a {p}|what is {o}|what did you change|why did you do that|why did you change the {p}|check it|check the {p}|does it work|does the {p} move|write {t} on it|put {t} on the {p}|{n}|{n} mm"""
OTHER = [x for l in OTHER.split("\n") for x in l.split("|")]
TWO = "make it {b}|add a {q}|make the {p} {b}|paint it {c}|remove the {q}|add a hole|write {t} on it|round the edges|make it {n} mm {a}"
EXTRA = "body|cover|stand|holder|lower part|upper part|left side|right side|inner tube|outer ring|main body|support|motor mount|bearing seat|front plate|back plate|bottom plate|cable guide|end cap|screw|nut|bolt|washer|gear|pinion|axle|wheel|rotor|housing|lens|mirror|battery box|circuit board|roof tile|front door|garden wall|petals|leaves|branch|trunk|head|ear|nose|left arm|right arm|eye|pocket|side wall|inner box|spacer|drip tray|filter|valve|piston|crankshaft|base ring|top ring|cross beam|roof beam".split("|")
FORWHOM = "for Mum|for Leo|for the kitchen|2|3|v2|test|final|small|with waves|for the car|blue|for work|old|new".split("|")

def name(): # of a project
    n = R.choice(OBJ).capitalize(); k = R.random()
    return f"{n} {A('|'.join(FORWHOM))}" if k < .2 else f"{R.choice(WORDS)} {n.lower()}" if k < .28 else f"{R.choice(SINGLE).capitalize()} {n.lower()}" if k < .4 else n
def called(n, ns):
    """How someone says a name: whole, or a word that only this one has."""
    n = n.lower(); words = n.split(); k = R.random()
    if len(words) > 1 and k < .5:
        own = [w for w in words if len(w) > 2 and w not in ("for", "the", "with", "old", "new") and sum(w in x.lower().split() for x in ns) == 1]
        if own: return R.choice(own)
    if len(words) > 2 and words[1] in ("for",) and k < .8: return n
    return n
def place():
    obj, ps, src = adjust.model(); k = R.random(); projects = list(dict.fromkeys(name() for _ in range(R.choice([0, 1, 2, 3, 4, 6, 10]))))
    if k < .8:
        own = [p["part"] for p in ps if p["kind"] in ("number", "switch") and p["part"] and p.get("dim") not in ("count", "spacing", "own")]
        parts = own[:3] + [R.choice(SINGLE + EXTRA) for _ in range(R.choice([0, 2, 3, 5, 8, 14]))]
        parts = [p.capitalize() for p in dict.fromkeys(parts)]; R.shuffle(parts)
        return dict(OPEN, parts=parts, projects=projects), obj, ps, src
    return dict(EMPTY if k < .87 else HOME, parts=[], projects=projects or [name(), name()]), obj, [], ""
def say(t, obj="", p=None, j=None, n=None):
    t = t.replace("{v}", A(VIEW)).replace("{on}", A(ON)).replace("{off}", A(OFF))
    x = art(R.choice(OBJ)); s = t.format(p=p or R.choice(SINGLE + EXTRA), q=R.choice(SINGLE), o=x if "{o}" in t and not re.search(r"(a|an|the|new|dark|light|black|white|another|open|example|that) \{o\}", t) else x.split(" ", 1)[1] if "the {o}" not in t else obj,
        j=(j or name()).lower(), n=n or R.choice([5, 20, 45, 80, 120, 200]), c=A(adjust.COLS), a=A(ADJ), b=A(CMP), t=R.choice(WORDS), k=R.randint(2, 6), m=R.randint(2, 6))
    return re.sub(r"\ba ([aeiou])", r"an \1", re.sub(r"\bme me\b", "me", re.sub(r"\bsee me the\b", "see the", s)))
KINDS = list(SAY) + ["SelectPart"] * 4 + ["SayValue"] * 5 + ["OpenProject"] * 4
NEEDS = {"Undo": "is_open", "Redo": "is_open", "ShowConversation": "is_open", "ShowProjects": "is_open", "ShowExamples": "", "ShowSettings": "", "LightAppearance": "", "DarkAppearance": "", "SystemAppearance": ""}
def rows(n):
    """(place, source, words, kind or None, item or None)"""
    out = []; seen = {bare(c["words"]) for c in cases()}
    while len(out) < n:
        at, obj, ps, src = place(); k = R.random(); kind = item = None
        if k < .56:
            kind = R.choice(KINDS)
            if kind == "SelectPart":
                if not at["parts"]:
                    w = say(A(PART), obj); kind = None
                else:
                    item = R.randrange(len(at["parts"])); own = at["parts"][item]; w = say(A(PART), obj, p=called(own, at["parts"]))
                    if any(plain(p["name"]).startswith(own.lower()) for p in ps if p["kind"] in ("text", "choice")): continue
            elif kind == "SayValue":
                if not ps: continue
                item = R.randrange(len(ps)); p = ps[item]
                if adjust.rival(p, ps): continue
                title = plain(p["name"]); d = DIMS.get(p.get("dim")) if p["kind"] == "number" else None
                if p["kind"] == "switch":
                    w = R.choice([f"does it have a {p['part']}", f"is the {p['part']} on", f"is there a {p['part']}", f"is the {p['part']} switched on", f"does it come with a {p['part']}"])
                    if any(p["part"] in x.lower() for x in at["parts"]): continue
                elif p["kind"] == "text": w = R.choice([f"what does the {title} say", f"what is the {title}", f"which words are on it", f"what's written on it", f"what does it say"])
                elif d and p["dim"] == "count": w = R.choice([f"how many {p['part']} are there", f"how many {p['part']} does it have", f"how many {p['part']}", f"number of {p['part']}?", f"count the {p['part']}", f"how many {p['part']} do we have now"])
                elif d and p["part"] and d[5] and p["dim"] not in ("angle", "reach", "spacing", "radius", "offset", "own", "size") and R.random() < .5:
                    a = A(d[5]).split()[-1]; be = "are" if p["part"].endswith("s") else "is"
                    if a in ("across", "diameter", "radius"): a = "wide"
                    w = R.choice([f"how {a} {be} the {p['part']}", f"how {a} {be} the {p['part']} now", f"tell me how {a} the {p['part']} {be}"])
                elif p["kind"] == "number" and p["part"] is None and p["dim"] in ("height", "width", "depth", "length", "size", "thickness", "diameter"): continue
                else: w = say(A(VALUE).replace("{n}", title), obj)
            elif kind == "OpenProject":
                if not at["projects"]: continue
                item = R.randrange(len(at["projects"])); w = say(A(PROJECT).replace("{n}", called(at["projects"][item], at["projects"])), obj)
                if at["has_model"] and any(x.lower() in w for x in at["parts"]): continue
            else:
                w = say(A(SAY[kind]), obj)
                if not at.get(NEEDS.get(kind, "has_model") or "is_open") and NEEDS.get(kind) != "":
                    kind = None # Not possible here, so the assistant has to explain.
                if any(plain(p["name"]) in w for p in ps): continue
                if kind in ("SayHeight", "SayWidth", "SayDepth") and any(x.lower() in w for x in at["parts"]): continue
        elif k < .62:
            # Two things at once.
            a = say(A(SAY[R.choice(list(SAY))]), obj); b = say(A(TWO), obj); w = R.choice([f"{a} and {b}", f"{b} and {a}", f"{a}, then {b}", f"{b}, then {a}"])
        elif k < .70:
            p = R.choice([x.lower() for x in at["parts"]] or [None]); w = say(R.choice([x for x in OTHER if "{p}" in x]), obj, p=p)
        elif k < .75:
            w = say(R.choice([x for x in OTHER if "{j}" in x]), obj, j=R.choice(at["projects"] or [None]))
        elif k < .85 and ps:
            p = R.choice(ps); w = " ".join(adjust.ask(p)[0].split()); 
        else: w = say(R.choice(OTHER), obj)
        w = talk(w)
        if len(w.split()) > 14 or bare(w) in seen: continue
        if kind and R.random() < .4 and re.match(r"(how|what|where|which|is|does|are)\b", w.lower()): w = w.rstrip("?.") + "?"
        out.append((at, src, w, kind, item))
    return out
def talk(s):
    s = " ".join(s.split()); r = R.random(); command = re.match(r"(show|open|bring|let me|take me|go|hide|turn|remove|switch|undo|redo|revert|make|use|draw|close|find|select|highlight|mark|point|put|add|set|load|tell|give|list|change|stop|restore)\b", s.lower())
    if r < .2 and command: s = R.choice(["please ", "can you ", "could you ", "now ", "ok, ", "hey, ", "would you "]) + s
    elif r < .26: s = R.choice(["ok, ", "so, ", "hey, ", "um, ", "and "]) + s
    elif r < .36 and command: s += R.choice([" please", " now", " again", " for me", " thanks", " for a moment"])
    r = R.random()
    return s[0].upper() + s[1:] if r < .3 else s + "." if r < .36 else s[0].upper() + s[1:] + "." if r < .42 else s
def bare(w): return re.sub(r"[^a-z0-9 ]", "", w.lower()).strip()
ALIKE = [["Undo", "Redo"], ["ShowModel", "ShowParameters", "ShowParts", "ShowConversation", "ShowRoom", "ShowProjects", "ShowExamples", "ShowSettings", "OpenProject", "SelectPart"],
 ["LightAppearance", "DarkAppearance", "SystemAppearance"], ["LinesOn", "LinesOff", "GridOn", "GridOff"], ["SayHeight", "SayWidth", "SayDepth", "SaySize", "SayPieces", "SayVolume", "SayValue"]]
def few(options, right, most):
    """The most alike are the ones to learn from, and scoring them all takes long."""
    if len(options) <= most: return options, right
    alike = next(({TEXT[k] for k in g} for g in ALIKE if options[right] in {TEXT[k] for k in g}), set())
    others = [i for i in range(len(options) - 1) if i != right]; R.shuffle(others); others.sort(key=lambda i: options[i] not in alike or R.random() < .3)
    keep = sorted({right, len(options) - 1, *others[:most - 2]})
    return [options[i] for i in keep], keep.index(right)
def questions(n):
    """Ready to train on: (question and text, options, place of the right one)."""
    rs = rows(n); base = [dict(place=a, source=s, words=w) for a, s, w, _, _ in rs]; out = []; follow = []
    for b, (_, _, _, kind, item), q in zip(base, rs, reader(base)):
        if q is None: continue
        right = len(q["options"]) - 1 if kind is None else q["options"].index(TEXT[kind])
        out.append((q["question"] + " " + q["about"], *few(q["options"], right, R.choice([7, 9, 14]))))
        if item is not None: follow.append((dict(b, answer=[right, 1000]), item))
    for (b, item), q in zip(follow, reader([b for b, _ in follow])):
        options = q["options"]; right = item
        if R.random() < .12 and len(options) > 2: options = options[:item] + options[item + 1:]; right = len(options) - 1 # It is not there.
        out.append((q["question"] + " " + q["about"], *few(options, right, R.choice([7, 9, 14]))))
    print("errands: rows", len(out), flush=True)
    return out
# The words of each kind, as the core writes them.
TEXT = {k: t for k, t in re.findall(r'\(Self::(\w+), "(.*?)"\)', open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../core/src/errand.rs")).read())}

def cases(path=os.path.join(os.path.dirname(os.path.abspath(__file__)), "errands.txt")):
    """The requests written by hand."""
    out = []; head = None
    for l in open(path):
        l = l.rstrip("\n")
        if l.startswith("== "): head = dict(name=l[3:], source=[], parts=[], projects=[], home=False); asks = False
        elif head is None: continue
        elif l == "--": asks = True
        elif not asks and l.startswith(("parts:", "projects:")): k, v = l.split(":", 1); head[k] = [x.strip() for x in v.split("|") if x.strip()]
        elif not asks and l == "home": head["home"] = True
        elif not asks: head["source"].append(l)
        elif "=>" in l:
            words, want = (x.strip() for x in l.rsplit("=>", 1)); either = want.startswith("?"); want = want.lstrip("? ")
            kind, _, item = (x.strip() for x in want.partition(":")); source = "\n".join(head["source"])
            item = None if not item else head["parts"].index(item) if kind == "SelectPart" else head["projects"].index(item) if kind == "OpenProject" else re.findall(r"^(\w+) = ", source, re.M).index(item)
            at = dict(OPEN if source else HOME if head["home"] else EMPTY, parts=head["parts"], projects=head["projects"])
            out.append(dict(model=head["name"], source=source, place=at, words=words, kind=None if kind == "-" else kind, item=item, either=either))
    return out
def measure(choose, cs, show=False):
    """`choose` takes (text, options) pairs and gives likelihoods. Returns counts: right, handed over without need, wrong."""
    base = [dict(place=c["place"], source=c["source"], words=c["words"]) for c in cs]; qs = reader(base)
    def ask(asked):
        there = [q for q in asked if q]; ps = iter(choose([(q["question"] + " " + q["about"], q["options"]) for q in there])); best = lambda p: [max(range(len(p)), key=p.__getitem__), int(max(p) * 1000)]
        return [best(next(ps)) if q else None for q in asked]
    first = ask(qs); last = [q is None or a[0] == len(q["options"]) - 1 for q, a in zip(qs, first)]
    details = reader([dict(b, answer=a or [999, 0]) for b, a in zip(base, first)]); second = ask([None if l else d for l, d in zip(last, details)])
    done = reader([dict(b, answer=a or [999, 0], detail=s or []) if not l else dict(b, answer=[999, 0], detail=[]) for b, a, s, l in zip(base, first, second, last)])
    tally = dict(right=0, handed=0, wrong=0)
    for c, a, s, g in zip(cs, first, second, done):
        got = (g["kind"], g["item"]) if g else None; want = (c["kind"], c["item"]) if c["kind"] else None
        k = "right" if got == want or (got is None and c["either"]) else "handed" if got is None else "wrong"; tally[k] += 1
        if show and k != "right": print(k, "|", c["model"], "|", c["words"], "| got", got, "want", want, a, s)
    return tally | dict(of=len(cs), errands=sum(c["kind"] is not None for c in cs))
def written(cs):
    """The hand-written set as single questions with one right answer, for `decide`."""
    cs = [c for c in cs if not c["either"]]; base = [dict(place=c["place"], source=c["source"], words=c["words"]) for c in cs]; follow = []
    for c, b, q in zip(cs, base, reader(base)):
        if q is None: continue
        right = q["options"].index(TEXT[c["kind"]]) if c["kind"] else len(q["options"]) - 1
        yield dict(question=q["question"], text=q["about"], options=q["options"], answer=right)
        if c["item"] is not None: follow.append((dict(b, answer=[right, 1000]), c["item"]))
    for (_, item), q in zip(follow, reader([b for b, _ in follow])): yield dict(question=q["question"], text=q["about"], options=q["options"], answer=item)
if __name__ == "__main__":
    for x in written(cases()): print(json.dumps(x, ensure_ascii=False))
