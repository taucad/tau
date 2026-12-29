----------------------------- MODULE SceneStart -----------------------------
(***************************************************************************)
(* Opening a project again: what the log, the plain files, the list beside *)
(* them and a drag that was cut short make of each other.                  *)
(*                                                                         *)
(* The LOG holds the changes of the main view. Its newest state is what is *)
(* RECORDED. The PLAIN files are a copy, written one after the other while *)
(* the project is open. The LIST says what was last written there in full, *)
(* with its version, and which versions were BEGUN since. A DRAFT is on    *)
(* the disk while a finger drags. The app can be stopped between any two   *)
(* writes. While it is closed another program can change the plain files,  *)
(* the list can be lost, and the log can lose its end, to damage or to an  *)
(* older backup.                                                           *)
(*                                                                         *)
(* An opening takes these steps, and each is one write:                    *)
(*   compare   What came from outside is worked out against what is        *)
(*             recorded, before the drag is. With a list that cannot be    *)
(*             used, a new one is written that says the files were written *)
(*             from the scene as it is recorded.                           *)
(*   drag      The draft is recorded, if it still can be.                  *)
(*   land      What came from outside is recorded, on top of it.           *)
(*   note      The list says what the files hold now.                      *)
(* A log with no change begins with the plain files, and the drag comes    *)
(* after them.                                                             *)
(*                                                                         *)
(* Every value that another program writes is new here: a value that the    *)
(* app wrote itself before the stop could be anybody's. A full disk is not *)
(* in this model.                                                          *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets, TLC

CONSTANTS Regs, MaxEdits, MaxOutside, MaxDrags, MaxStops, MaxDamages, MaxLosses,
          Order,     \* "work out first", or "drag first" as before round 16
          Compare,   \* against what is "recorded" before the drag, or "with the drag" in it
          Renew,     \* "first": a list that cannot be used is replaced before the drag is recorded; "last": after all
          Unlisted,  \* without a usable list the files are "compared", or "ignored"
          Note,      \* at the end the list is written "always", or only when something came in ("changed")
          Begin,     \* a save that begins "adds" its version to the list, or "replaces" the list by it
          Dropped    \* a draft that cannot be recorded is "removed", or "kept" on the disk

None == [none |-> TRUE]
AppValues == 0..1
Values == AppValues \cup 9..(8 + MaxOutside)

VARIABLES
    log,        \* a sequence of [id, by, req, state]: `state` is the scene after it
    plain,      \* the plain files
    list,       \* None, or [done |-> [id, state] or None, begun |-> set of ids]
    draft,      \* None, or [req, reg, base, now]
    pc,         \* "closed", "compare", "drag", "land", "note" or "open"
    came,       \* the registers that came from outside, as this opening worked them out
    saving,     \* None, or [id, state, left]
    next,       \* the next name
    counts,     \* what has happened, for the bounds
    outside,    \* ghost: registers that another program changed since the last opening ended
    excused,    \* ghost: registers in which the files differed from what is recorded when the list or the log's end went
    lost,       \* ghost: the log has lost something since the last opening ended
    fresh,      \* ghost: nothing has happened since this opening ended
    old,        \* ghost: the drags that were on the disk when an opening ended
    wrong       \* ghost: what an opening did that it should not

(* Registers that trade names give the same runs. *)
Alike == Permutations(Regs)

vars == <<log, plain, list, draft, pc, came, saving, next, counts, outside, excused, lost, fresh, old, wrong>>

Ids(l) == {l[i].id : i \in DOMAIN l}
Reqs(l) == {l[i].req : i \in DOMAIN l}
HasLog == Len(log) > 0
Recorded == log[Len(log)].state
At(id) == (CHOOSE i \in DOMAIN log : log[i].id = id)
StateAt(id) == log[At(id)].state
Entry(by, req, state) == [id |-> next, by |-> by, req |-> req, state |-> state]

Usable(l) == /\ l # None
             /\ l.begun \subseteq Ids(log)
             /\ l.done # None => l.done.id \in Ids(log)

Count(what) == counts' = [counts EXCEPT ![what] = @ + 1]

Init ==
    /\ log = <<>>
    /\ plain = [r \in Regs |-> 0]
    /\ list = None
    /\ draft = None
    /\ pc = "closed"
    /\ came = {}
    /\ saving = None
    /\ next = 1
    /\ counts = [edits |-> 0, outside |-> 0, drags |-> 0, stops |-> 0, damages |-> 0, losses |-> 0]
    /\ outside = {} /\ excused = {} /\ lost = FALSE /\ fresh = FALSE /\ old = {} /\ wrong = {}

-----------------------------------------------------------------------------
(* While the project is closed *)

Outside(r) ==
    /\ pc = "closed" /\ counts.outside < MaxOutside
    /\ plain' = [plain EXCEPT ![r] = 9 + counts.outside]
    /\ outside' = outside \cup {r}
    /\ Count("outside")
    /\ UNCHANGED <<log, list, draft, pc, came, saving, next, excused, lost, fresh, old, wrong>>

LoseList ==
    /\ pc = "closed" /\ counts.damages < MaxDamages /\ list # None
    /\ list' = None
    /\ excused' = excused \cup (IF HasLog THEN {r \in Regs : plain[r] # Recorded[r]} ELSE Regs)
    /\ Count("damages")
    /\ UNCHANGED <<log, plain, draft, pc, came, saving, next, outside, lost, fresh, old, wrong>>

LoseEnd(length) ==
    /\ pc = "closed" /\ counts.losses < MaxLosses /\ length < Len(log)
    /\ log' = SubSeq(log, 1, length)
    /\ excused' = excused \cup (IF length = 0 THEN Regs ELSE {r \in Regs : plain[r] # log[length].state[r]})
    /\ lost' = TRUE
    /\ Count("losses")
    /\ UNCHANGED <<plain, list, draft, pc, came, saving, next, outside, fresh, old, wrong>>

-----------------------------------------------------------------------------
(* Opening *)

(* The registers that came from outside, going by list `l` and by the state `now`. *)
Came(l, now) ==
    {r \in Regs :
        /\ plain[r] # now[r]
        /\ l.done # None => plain[r] # l.done.state[r]
        /\ \A id \in l.begun : plain[r] # StateAt(id)[r]}

AsRecorded == [done |-> [id |-> log[Len(log)].id, state |-> Recorded], begun |-> {}]

Open ==
    /\ pc = "closed"
    /\ pc' = "compare"
    /\ UNCHANGED <<log, plain, list, draft, came, saving, next, counts, outside, excused, lost, fresh, old, wrong>>

(* What came from outside, going by the list there is, or by none. *)
WorkOut(now) ==
    IF Usable(list) THEN Came(list, now)
    ELSE IF list = None /\ Unlisted = "ignored" THEN {}
    ELSE {r \in Regs : plain[r] # now[r]}

DoCompare ==
    /\ pc = "compare" /\ HasLog
    /\ came' = WorkOut(Recorded)
    /\ list' = IF Usable(list) \/ Renew = "last" THEN list ELSE AsRecorded
    /\ pc' = "drag"
    /\ UNCHANGED <<log, plain, draft, saving, next, counts, outside, excused, lost, fresh, old, wrong>>

(* The scene begins with the plain files. *)
Begins ==
    /\ pc = "compare" /\ ~HasLog
    /\ IF Order = "drag first" /\ draft # None /\ draft.base = 0
       THEN /\ log' = <<Entry("drag", draft.req, [[r \in Regs |-> 0] EXCEPT ![draft.reg] = draft.now])>>
            /\ next' = next + 1
            /\ came' = {}
       ELSE /\ log' = <<Entry("plain", 0, plain)>>
            /\ next' = next + 1
            /\ came' = {}
    /\ pc' = "drag"
    /\ UNCHANGED <<plain, list, draft, saving, counts, outside, excused, lost, fresh, old, wrong>>

Keeps == draft # None /\ draft.req \notin Reqs(log) /\ Recorded[draft.reg] = draft.base

DoDrag ==
    /\ pc = "drag"
    /\ LET lands == Keeps
           after == IF lands THEN [Recorded EXCEPT ![draft.reg] = draft.now] ELSE Recorded
       IN
       /\ log' = IF lands THEN Append(log, Entry("drag", draft.req, after)) ELSE log
       /\ next' = IF lands THEN next + 1 ELSE next
       /\ came' = IF Compare = "with the drag" THEN WorkOut(after) ELSE came
       /\ wrong' = wrong
            \cup (IF lands /\ draft.req \in old THEN {"an old drag"} ELSE {})
            \cup (IF ~lands /\ draft # None /\ draft.req \notin Reqs(log) /\ ~lost /\ draft.req \notin old
                  THEN {"a drag dropped"} ELSE {})
    /\ pc' = "land"
    /\ UNCHANGED <<plain, list, draft, saving, counts, outside, excused, lost, fresh, old>>

DoLand ==
    /\ pc = "land"
    /\ draft' = IF Dropped = "kept" /\ draft # None /\ draft.req \notin Reqs(log) THEN draft ELSE None
    /\ IF came = {}
       THEN UNCHANGED <<log, next, wrong>>
       ELSE /\ log' = Append(log, Entry("plain", 0, [r \in Regs |-> IF r \in came THEN plain[r] ELSE Recorded[r]]))
            /\ next' = next + 1
            /\ wrong' = IF came \subseteq outside \cup excused THEN wrong ELSE wrong \cup {"nobody's work"}
    /\ pc' = "note"
    /\ UNCHANGED <<plain, list, came, saving, counts, outside, excused, lost, fresh, old>>

DoNote ==
    /\ pc = "note"
    /\ list' = IF Note = "always" \/ came # {} THEN [done |-> [id |-> log[Len(log)].id, state |-> plain], begun |-> {}]
               ELSE list
    /\ pc' = "open"
    /\ fresh' = TRUE
    /\ old' = old \cup (IF draft # None THEN {draft.req} ELSE {})
    /\ UNCHANGED <<log, plain, draft, came, saving, next, counts, outside, excused, lost, wrong>>

(* What was to be judged is judged, and the app is used. *)
Goes == /\ fresh' = FALSE
        /\ outside' = {} /\ excused' = {} /\ lost' = FALSE
        /\ UNCHANGED <<old, wrong, pc, came>>

-----------------------------------------------------------------------------
(* While it is open *)

(* What is under the hand changes for nobody else. *)
Held(r) == draft # None /\ draft.req \notin Reqs(log) \cup old /\ draft.reg = r

Edit(r, v) ==
    /\ pc = "open" /\ counts.edits < MaxEdits /\ Recorded[r] # v /\ ~Held(r)
    /\ log' = Append(log, Entry("edit", 0, [Recorded EXCEPT ![r] = v]))
    /\ next' = next + 1
    /\ Count("edits")
    /\ Goes
    /\ UNCHANGED <<plain, list, draft, saving>>

Drag(r, v) ==
    /\ pc = "open" /\ counts.drags < MaxDrags /\ draft = None /\ Recorded[r] # v
    /\ draft' = [req |-> next, reg |-> r, base |-> Recorded[r], now |-> v]
    /\ next' = next + 1
    /\ Count("drags")
    /\ Goes
    /\ UNCHANGED <<log, plain, list, saving>>

Lift ==
    /\ pc = "open" /\ Keeps /\ draft.req \notin old
    /\ log' = Append(log, Entry("drag", draft.req, [Recorded EXCEPT ![draft.reg] = draft.now]))
    /\ next' = next + 1
    /\ Goes
    /\ UNCHANGED <<plain, list, draft, saving, counts>>

Forget ==
    /\ pc = "open" /\ draft # None /\ draft.req \in Reqs(log)
    /\ draft' = None
    /\ Goes
    /\ UNCHANGED <<log, plain, list, saving, next, counts>>

BeginSave ==
    /\ pc = "open" /\ saving = None /\ plain # Recorded
    /\ LET id == log[Len(log)].id IN
       /\ list' = IF Begin = "adds" /\ list # None THEN [list EXCEPT !.begun = @ \cup {id}]
                  ELSE [done |-> None, begun |-> {id}]
       /\ saving' = [id |-> id, state |-> Recorded, left |-> {r \in Regs : plain[r] # Recorded[r]}]
    /\ Goes
    /\ UNCHANGED <<log, plain, draft, next, counts>>

WriteOne(r) ==
    /\ pc = "open" /\ saving # None /\ r \in saving.left
    /\ plain' = [plain EXCEPT ![r] = saving.state[r]]
    /\ saving' = [saving EXCEPT !.left = @ \ {r}]
    /\ Goes
    /\ UNCHANGED <<log, list, draft, next, counts>>

EndSave ==
    /\ pc = "open" /\ saving # None /\ saving.left = {}
    /\ list' = [done |-> [id |-> saving.id, state |-> saving.state], begun |-> {}]
    /\ saving' = None
    /\ Goes
    /\ UNCHANGED <<log, plain, draft, next, counts>>

(* The app is stopped, also in the middle of an opening. *)
Stop ==
    /\ pc # "closed" /\ counts.stops < MaxStops
    /\ pc' = "closed" /\ came' = {} /\ saving' = None /\ fresh' = FALSE
    /\ Count("stops")
    /\ IF pc = "open" THEN outside' = {} /\ excused' = {} /\ lost' = FALSE
       ELSE UNCHANGED <<outside, excused, lost>>
    /\ UNCHANGED <<log, plain, list, draft, next, old, wrong>>

Next ==
    \/ \E r \in Regs : Outside(r) \/ WriteOne(r) \/ \E v \in AppValues : Edit(r, v) \/ Drag(r, v)
    \/ LoseList \/ \E length \in 0..Len(log) : LoseEnd(length)
    \/ Open \/ DoCompare \/ Begins \/ DoDrag \/ DoLand \/ DoNote
    \/ Lift \/ Forget \/ BeginSave \/ EndSave \/ Stop

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK ==
    /\ plain \in [Regs -> Values]
    /\ pc \in {"closed", "compare", "drag", "land", "note", "open"}
    /\ \A i \in DOMAIN log : log[i].state \in [Regs -> Values]

(* The scene begins with what the plain files say, never with a drag. *)
BeginsWithThePlainFiles == HasLog => log[1].by = "plain"

(* What another program wrote is in force when the project is open again. *)
OutsideLands == fresh => \A r \in outside : Recorded[r] = plain[r]

(* An opening makes no change that nobody made. It may take the files for somebody's work only where they differed from what
   was recorded at the moment when the list or the end of the log was lost. *)
NothingInvented == "nobody's work" \notin wrong

(* A drag that was cut short is in the history, unless the log has lost what it was made on. *)
DragIsKept == "a drag dropped" \notin wrong

(* A drag that was given up does not come back at a later opening. *)
NoOldDrag == "an old drag" \notin wrong
=============================================================================
