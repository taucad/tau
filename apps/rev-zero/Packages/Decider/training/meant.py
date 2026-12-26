"""Training questions about whether words heard in a spoken conversation were meant for the app.

The question, the options and `text` are those of App/Voice/Heard.swift, word for word."""
import json, os, random, re, sys
import adjust, commands, data
R = random.Random(31)
A = lambda s: R.choice(s.split("|"))
QUESTION = "Was this said to the assistant in the 3D modelling app?"
OPTIONS = ["Yes. It asks for something, answers the assistant, or is about the model.",
           "No. It is said to someone else, or is about something else."]
def text(place, last, heard):
    """What the model reads. `place` is the name of the open project, or None."""
    said = f" The assistant {'asked' if last.endswith('?') else 'said'}: {last}" if last else ""
    return (f"“{place}” is open." if place else "No model is open.") + said + " Heard: " + heard

# To the app, beyond what data.py, adjust.py and commands.py ask for.
TALK = "hmm, that's too {j}|I don't like the {p}|I like the {p}|the {p} looks {j}|the {p} looks a bit {j} to me|does the {p} have to be that {j}?|is that {j} enough?|will it hold a {o}?|will that break?|would it fit in a {o}?|can I print that?|can you see what I mean?|that's not what I meant|that's not what I said|yes, like that|exactly like that|almost, a bit more|a bit less|no, the other one|the other side|wait|wait, stop|stop, stop|hold on, not so {j}|never mind|never mind, leave it|forget the {p}|actually no|actually, make it {j}|let me think, maybe {n} millimetres|I think {n} would be better|what if the {p} was {j}?|what about a {o} instead?|how about a {c} one?|let's try {c}|try it without the {p}|and the {p}?|and now the {p}|now the same for the {p}|what did you change?|what are you doing?|are you done?|how long will it take?|is it ready?|did you hear me?|can you hear me?|are you still there?|say that again|what did you say?|I said {n}, not {m}|{n}, not {m}|I meant the {p}|no no, the {p}|sorry, I meant {n}|so I have this {o} and it needs a {p}|it's for my {o}, it's about {n} centimetres wide|it has to go under the {o}|my {o} is {n} millimetres thick|it should look like a {o}|like a {o} but {j}er|you know, the thing that holds a {o}|I measured it, it's {n} by {m}|it broke right at the {p}|the last one was too {j}|the printer can't do that|I only have {c} filament|great, thank you|thanks, that's it|lovely|that's perfect|good, next|okay, go|yes, do it|looks good, what's next?|show it to me|turn it around|I can't see the {p}|where did the {p} go?|why is the {p} {j}?|can it be {j}er?|what do you suggest?|you choose|surprise me|do both|start again|let's start over|make another one|help|help me with the {p}|what can you make?|what can I say?"
ADJ = "big|small|thick|thin|tall|short|wide|narrow|round|heavy|deep|steep|plain|sharp"
# Something new for the model, often with neither “it” nor a name in it, and what the thing will do in real life.
NEW = "arm rest|foot rest|second shelf|drawer|door|window|roof|chimney|ladder|step|wheel|pair of wheels|pocket|slot|slit|handle|lid|hinge|hook|hanging loop|drain hole|drip tray|cable hole|screw hole|corner brace|cross bar|railing|cushion|headrest|canopy|flag|face|tail|pair of ears|name plate|border|pattern|label|divider|spout|stand|clip|rubber foot|groove|notch|rim|logo"
ADD = "add {a}|add {a} please|add {a} on the left|add {a} at the front|add {a} too|and {a}|and {a} as well|also {a}|maybe {a}|with {a}|plus {a}|one more {b}|another {b}|put {a} on top|put {a} at the back|put {a} underneath|give it {a}|I'd like {a}|it needs {a}|there should be {a}|could we have {a}|what about {a}|how about {a}|stick {a} on|no {b}|without the {b}|take off the {b}|lose the {b}|bigger {b}|a round {b}|a longer {b}"
USE = "can I stand on it|can I stand on this|can you lean on that|could a child climb on it|would it carry a grown-up|would that hold two people|how many people fit on it|how much weight can it take|is that strong enough for a person|is it safe for children|is this safe for food|can a cat sleep in it|can birds get in|does it float|will it leak|can it hold water|can it stay outside|will it rust|will it survive the rain|does that go in the dishwasher|can it take hot water|will it melt in the sun|will it fall over in the wind|would that fit through a door|does it fold|does the {b} open|can you take the {b} off|can the {b} turn|do I need glue for that|do I need screws|how do I put it together|how do I hang it up|can people use it standing|is that comfortable|would you use it|how heavy would that be|what does it cost to print|which way up do I print it|can it be made of wood|what is the {b} for|do we need the {b}"
ASKED = {
 "How {j} should it be?": "{n}|{n} millimetres|about {n}|{n}, maybe {m}|not too {j}|as {j} as you can|like a {o}|I don't know, you decide|the same as before|{j}er than now|let me measure, it's {n}",
 "Which part do you mean?": "the {p}|the {p}, of course|the {c} one|the one on the left|that one there|all of them|both|the one I selected",
 "What colour would you like?": "{c}|{c} please|maybe {c}|{c}, or something like it|any|the same as the {p}|I don't mind",
 "Should I add a {p}?": "yes|yeah, go on|no|no thanks|not yet|only if it still prints|yes, a small one|sure, why not",
 "What would you like to make?": "a {o}|a {c} {o}|a {o} with a {p}|something for my {o}|I'm not sure yet|a small {o} for my desk|the same {o} as last time",
 "Do you want one {p} or two?": "one|two|two please|just one|one on each side|as many as fit",
 "What is it for?": "my {o}|a {o}|holding a {o}|it's a present|for the kitchen|to hang a {o} on|it goes under the {o}",
}
SAID = "The {p} is {n} mm now.|Done, it is {c} now.|I made the {p} {j}er.|I added a {p}.|Here is your {o}.|I’m making it {j}er, one moment.|It is {n} mm tall.|That did not work out."

# To someone else, or to nobody.
WHO = "mum|dad|love|honey|darling|mate|Sam|Emma|Leo|Anna|Ben|Priya|kids|guys|sweetheart|Tom|Mia|grandma|boss"
THEY = "he|she|they|my sister|my brother|the neighbour|my boss|the doctor|the plumber|your mother|the teacher|Anna|Tom|the landlord|the kids"
FOOD = "pasta|soup|pizza|rice|toast|eggs|curry|salad|a sandwich|ice cream|noodles|pancakes|leftovers"
THING = "keys|wallet|jacket|shoes|charger|bag|umbrella|homework|laptop|headphones|towel|passport|remote|post|shopping|bike|washing|bins|dishes"
WHEN = "at three|at half past six|tomorrow|tonight|on Monday|on Friday|next week|in ten minutes|in an hour|after lunch|before eight|this weekend|later"
PLACE = "the shop|school|the dentist|work|the station|the airport|the park|the garage|the office|the gym|town|the doctor's"
CHAT = "{w}, can you get the door?|{w}, have you seen my {t}?|{w}, dinner|{w}, come here a second|{w}, not now|{w}, stop that|{w}, be careful|{w}, get your {t}|don't forget your {t}|where's my {t}?|where are the {t}?|whose {t} is this?|did you bring the {t}?|put your {t} away|I left my {t} at {l}|do you want {f}?|do you want some {f}?|we're having {f}|there's {f} in the kitchen|we're out of milk|is there any {f} left?|this {f} is really good|the {f} is burning|I'm starving|who wants tea?|shall I put the kettle on?|{y} said {h} would come {e}|{y} called again|{y} is at {l}|{y} never listens|{y} won't be here {e}|I told {i} already|what did {y} say?|have you spoken to {y}?|I have to be at {l} {e}|I'm picking {i} up {e}|can you pick {i} up {e}?|let's go to {l} {e}|we leave {e}|we're going to be late|what time is the appointment?|what time does it start?|it starts {e}|see you {e}|hello, yes, speaking|hi, it's me|yes, I'm still on hold|can I call you back {e}?|I'll ring you {e}|sorry, I'm on the phone|sorry, wrong number|no, I'm not interested, thank you|bye, love you|bye bye|take care|yes, I can hear you, can you hear me on your end, {w}?|the line is bad, I'll call again|who was that?|who's at the door?|just leave it on the doorstep|sign here?|down, get down|good girl|good dog, sit|no barking|off the sofa|come on, walkies|leave the cat alone|did you brush your teeth?|time for bed|five more minutes, then bed|say sorry to your sister|stop fighting, both of you|wash your hands|careful, it's hot|don't run in the house|I'm in the bathroom|give me a minute, {w}|shh, the baby's asleep|can you turn that down?|turn the telly off|what's on tonight?|who's playing?|what a goal|I can't believe they lost|this song is great|next song|it's raining again|it's so cold in here|open a window, would you|close the window, please|the heating is broken|did you pay the electricity bill?|the car needs petrol|there's a parking space over there|turn left here|mind the step|excuse me, is this seat taken?|two tickets, please|a coffee, please|with card, please|keep the change|how much is that?|I'll have the {f}|the bill, please|I'm so tired|my back hurts|ouch|ow, that hurt|bless you|excuse me|oh no, my phone's nearly dead|I need a new phone|where was I?|what was I going to do?|I'll do it {e}|remind me to call {y}|happy birthday|congratulations|how was your day?|fine, and yours?|did you sleep well?|I had a strange dream|are you coming or not?|I'm coming|wait for me|just a second, {w}|one moment, I'm talking to the phone|I'm trying out an app, {w}|it's an app, you tell it what to make|don't talk while I'm doing this|{w}, look at this|look, {w}, look what it can do|she's making something on her phone|the meeting is {e}|can you share your screen?|you're on mute|I'll send you the slides {e}|let's take that offline|the deadline is {e}|has {y} approved it?|I'll put it in the calendar|the invoice still isn't paid|and in other news, the minister said today|scores tonight, two one to the home side|this programme contains flashing images|stay tuned after the break|terms and conditions apply|mind the gap|the next stop is {l}|please hold, your call is important to us|once upon a time there was a little bear|and then the prince said to the dragon|add {f} to the list|add it to the shopping list|put some music on|put the {t} in the car|put it on the table, {w}|put that back|hand me the {t}|pass me that {t}, will you|bring me the {t}|give me the {t}|hold this for a second|take the {t} with you|can we sit over there?|can I sit here?|you can sit down, {w}|sit still|stand up, {w}|is that chair free?|the {t} is finished|the {t} are finished|the taxi is here|the parcel has arrived|there's someone at the door|another {f}, please|one more {f}, please|and a glass of water|{f} for two, please|no {f} for me|the wifi is down again|which floor is it?|is this the way to {l}?|how much further is it?"
ASIDE = ["", "", "", "", "um, ", "oh, ", "yeah, ", "no, ", "hang on, ", "sorry, ", "okay, ", "well, "]
def other():
    return A(CHAT).format(w=A(WHO), t=A(THING), f=A(FOOD), y=A(THEY), h=A("he|she|they"), i=A("him|her|them|the kids|Leo|Mia"), e=A(WHEN), l=A(PLACE))
def fill(t):
    n = R.choice([2, 3, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 60, 80, 120])
    say = lambda v: spoken(v) if R.random() < .5 else str(v)
    return t.format(j=A(ADJ), p=R.choice(adjust.SINGLE.split("|") if isinstance(adjust.SINGLE, str) else adjust.SINGLE), o=R.choice(adjust.OBJ.split("|") if isinstance(adjust.OBJ, str) else adjust.OBJ), c=A(adjust.COLS), n=say(n), m=say(n + R.choice([1, 2, 5, 10]))).replace("biger", "bigger").replace("thiner", "thinner").replace("wideer", "wider")
ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
TENS = "- - twenty thirty forty fifty sixty seventy eighty ninety".split()
def spoken(v):
    if v < 20: return ONES[v]
    if v < 100: return TENS[v // 10] + (" " + ONES[v % 10] if v % 10 else "")
    return "a hundred" + (" and " + spoken(v - 100) if v > 100 else "")
def new(t):
    b = A(NEW); return t.format(a=("an " if b[0] in "aeiou" else "a ") + b, b=b)
def heard(s):
    """As a transcript has it: hesitations, few marks, now and then a word said twice or a start left out."""
    s = R.choice(ASIDE) + s if R.random() < .4 else s
    w = s.split()
    if R.random() < .08 and len(w) > 2: i = R.randrange(len(w)); w.insert(i, w[i])
    if R.random() < .1 and len(w) > 3: w.insert(R.randrange(1, len(w)), R.choice(["um", "uh", "like", "you know"]))
    s = " ".join(w); r = R.random()
    if r < .35: s = re.sub(r"[.,?!]", "", s).lower()
    elif r < .8: s = s[0].upper() + s[1:]; s += "" if s[-1] in ".?!" else "."
    return s
def outside():
    """Real speech that is not for the app: wishes to a speaker at home (MASSIVE) and telephone calls (MultiNLI)."""
    from datasets import load_dataset
    home = [r["text"] for r in load_dataset("mteb/amazon_massive_intent", "en", split="train")]
    # “Stop”, “yes” or “what can you do” would be for the app here.
    home = [x for x in home if len(x.split()) > 3 and not re.search(r"\b(you|stop|colou?r|bigger|smaller|undo|project|model)\b", x)]
    calls = [r["premise"] for r in load_dataset("nyu-mll/multi_nli", split="train[:120000]") if r["genre"] == "telephone"]
    calls = [re.sub(r"\s+", " ", x) for x in dict.fromkeys(calls) if 3 < len(x.split()) < 30]
    R.shuffle(home); R.shuffle(calls); return home, calls
def rows(n, home=(), calls=()):
    """(place, what the assistant said last, what was heard, whether it was for the app)"""
    out = []; plain = lambda x: re.sub(r"[^a-z0-9 ]", "", x.lower()).strip(); seen = {x for p in SETS for x in (plain(c["heard"]) for c in cases(p)) if len(x.split()) > 2}; home, calls = list(home), list(calls)
    objects = adjust.OBJ.split("|") if isinstance(adjust.OBJ, str) else adjust.OBJ
    asks = [k for k in commands.SAY if k not in ("Open", "Rename", "Height", "Size", "Part")]
    while len(out) < n:
        place = commands.title(R.choice(objects)) if R.random() < .75 else None
        last = "" if R.random() < .45 else fill(R.choice(list(ASKED))) if R.random() < .5 else fill(A(SAID))
        if R.random() < .5:
            r = R.random(); mine = True
            if last.endswith("?") and r < .75:
                form = next(k for k in ASKED if re.fullmatch(re.escape(k).replace(r"\{j\}", ".+").replace(r"\{p\}", ".+"), last)); w = fill(A(ASKED[form]))
            elif r < .4: w = fill(A(TALK))
            elif r < .5: w = A(commands.SAY[R.choice(asks)])
            elif r < .6 and place: w = new(A(ADD if R.random() < .6 else USE))
            elif r < .75 or not place:
                c, w, _ = data.one(); place = None if c.startswith("No") else place or commands.title(R.choice(objects))
                if "assistant" in c: continue
            else:
                ps = adjust.model()[1]; w = adjust.ask(R.choice(ps))[0]
            # Someone turns to the app or away from it: any part that is for it makes it the app's.
            r = R.random()
            if r < .08: w = other() + R.choice([". ", ", ", ". Okay, ", ". Sorry. ", ". Anyway, "]) + w
            elif r < .16: w += R.choice([". ", ", ", " ", ". Hang on. "]) + other()
        else:
            mine = False; r = R.random()
            w = home.pop() if home and r < .2 else calls.pop() if calls and r < .4 else other()
            if R.random() < .15: w += R.choice([". ", ", ", " "]) + other()
        w = heard(w)
        if not w or any(x in plain(w) for x in seen): continue
        out.append((place, last, w, mine))
    return out
def questions(n):
    """Ready to train on: (question and text, options, place of the right one)."""
    out = []
    for place, last, w, mine in rows(n, *outside()):
        o = list(OPTIONS); at = 0 if mine else 1
        if R.random() < .5: o.reverse(); at = 1 - at
        out.append((QUESTION + " " + text(place, last, w), o, at))
    return out
SETS = [os.path.join(os.path.dirname(os.path.abspath(__file__)), name) for name in ("meant.txt", "meant_check.txt")]
def cases(path=SETS[0]):
    """What was written by hand. The training text was improved by looking at the first set only."""
    out = []
    for l in open(path):
        if l.startswith("#") or "=>" not in l: continue
        said, want = (x.strip() for x in l.rsplit("=>", 1)); place, last, w = (x.strip() for x in said.split("|"))
        out.append(dict(place=None if place == "Nothing" else place, last=last, heard=w, want=want))
    return out
def measure(choose, cs, show=False, sure=900):
    """Returns counts. `lost` is what matters: words for the app that it would not have listened to."""
    got = choose([(QUESTION + " " + text(c["place"], c["last"], c["heard"]), OPTIONS) for c in cs])
    tally = dict(heeded=0, lost=0, passed=0, kept=0)
    for c, p in zip(cs, got):
        over = int(p[1] * 1000) >= sure
        if c["want"] == "?": k = None
        elif c["want"] == "app": k = "lost" if over else "heeded"
        else: k = "passed" if over else "kept"
        if k: tally[k] += 1
        if show and k in ("lost", "kept"): print(k, "|", c["place"], "|", c["last"], "|", c["heard"], round(p[1], 3))
    return tally
if __name__ == "__main__":
    if sys.argv[1:] == ["look"]:
        for r in rows(60, *outside()): print("app " if r[3] else "else", "|", r[0], "|", r[1], "|", r[2])
    else:
        for c in (c for p in SETS for c in cases(p)):
            if c["want"] != "?": print(json.dumps(dict(question=QUESTION, text=text(c["place"], c["last"], c["heard"]), options=OPTIONS, answer=["app", "else"].index(c["want"])), ensure_ascii=False))
