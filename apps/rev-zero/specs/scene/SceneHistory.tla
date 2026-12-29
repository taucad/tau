---------------------------- MODULE SceneHistory ----------------------------
(***************************************************************************)
(* The history of one Rev0 scene on several devices. README.md beside this *)
(* file says what is checked and maps each action to the code to come.     *)
(*                                                                         *)
(* A history is a set of EVENTS that only grows. An event is a CHANGE,     *)
(* which gives values to some registers at once, or a MARK, which raises   *)
(* the undo length of some changes. A change counts while its undo length  *)
(* is even. A register goes to the visible change that wrote it last,      *)
(* where "last" is the stamp order: depth in the history first, then the   *)
(* event's hash. A fresh value is named by the id of the change that made  *)
(* it, so a value can be followed wherever it goes; 0 is "unset".          *)
(*                                                                         *)
(* An event follows `par`, the newest events its author had on screen. One *)
(* press of Undo or Redo is one mark, so it lands whole or not at all.     *)
(*                                                                         *)
(* A change serves a REQUEST: one message of the person with everything    *)
(* that agents do for it, or one thing the person did by hand. The device  *)
(* that lands a change names its STEP: the step of                         *)
(* the newest event on its screen when that event is a change of the same  *)
(* request made here, and a name nobody used before otherwise. So the      *)
(* changes of a request are one step while nothing else lands between      *)
(* them, two requests may take turns, and a device remembers nothing to    *)
(* name a step. Undo takes back a step. Going back to an earlier version   *)
(* (REWIND) is one change that writes that version's values to the         *)
(* registers that differ, so it is named like any other change and one     *)
(* Undo takes back the step it is in.                                      *)
(*                                                                         *)
(* A device keeps the events it holds (`log`), the scene it has worked out *)
(* from some of them (`mat`, which is saved), and the events it holds but  *)
(* has not worked in yet (`queue`, lost when the app is killed). Any event *)
(* ever made may arrive at any device at any time, in any order, more than *)
(* once or never.                                                          *)
(*                                                                         *)
(* Switches. The first value of each is the design; the others are         *)
(* mistakes that the properties must catch.                                *)
(*   Admission "closed":  take an event when all it follows or marks is    *)
(*                        held                                             *)
(*             "arrival": take every event as it arrives                   *)
(*   Winner    "stamp":   a register goes to the later stamp               *)
(*             "arrival": a register goes to the change that arrived last  *)
(*   Marks     "length":  a mark gives lengths, and the greatest counts    *)
(*             "toggle":  every mark flips its changes                     *)
(*   Restart   "check":   after a restart, compare the saved scene with    *)
(*                        the events held, then catch up or work it out    *)
(*                        again                                            *)
(*             "trust":   use the saved scene as it is                     *)
(*   Steps     "fresh":   a new step gets a name nobody used before        *)
(*             "counter": a new step gets the device's next number         *)
(*             "request": a step is a request, whatever landed in between  *)
(*   Parents   "shown":   an event follows what its author had on screen   *)
(*             "held":    an event follows everything the device holds     *)
(*   Early     "retry":   an event that came too early can come again      *)
(*             "forget":  it is remembered as refused                      *)
(*   Fresh     "checked": Redo takes back a press only if that press had   *)
(*                        seen every change that counts now                *)
(*             "ignored": Redo is on whenever something is hidden          *)
(*   Back      "change":  going back is one change with the old values     *)
(*             "mark":    it is one mark that flips the changes that       *)
(*                        differ                                           *)
(* Scope and HashOrder are not mistakes. Scope "own" makes the buttons act *)
(* on the device's own changes only. HashOrder "reverse" gives later       *)
(* events smaller hashes, because a hash says nothing about time.          *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS Devices, Regs, MaxReqs,
          MaxEvents, MaxUndo, MaxRedo, MaxRewind, MaxCrashes, MaxRestores,
          Admission, Winner, Marks, Restart, Steps, Parents, Early, Fresh, Back,
          Scope, HashOrder

VARIABLES ev,       \* every event ever made, by id
          log,      \* the events each device holds
          mat,      \* the scene each device has worked out, and from which events
          queue,    \* events held but not worked in yet
          refused,  \* events a device will not take (only with Early = "forget")
          ctr,      \* a saved counter (only with Steps = "counter")
          left,     \* how many of each button press and misfortune may still happen
          \* The rest only records what happened, so that the properties can speak of it.
          line,     \* for a device that worked alone: the scenes its steps led through
          pos,      \* and where it stands among them
          alone,
          armed,    \* what a device did last, and the scene before it
          okRedo, okRewind, okFrame, okBack, okArrive

vars == <<ev, log, mat, queue, refused, ctr, left,
          line, pos, alone, armed, okRedo, okRewind, okFrame, okBack, okArrive>>

Ids == 1..Len(ev)
NewId == Len(ev) + 1
Max(S) == IF S = {} THEN 0 ELSE CHOOSE x \in S : \A y \in S : y <= x
Zero == [r \in Regs |-> 0]
None == [kind |-> "none", win |-> Zero]
Alike == Permutations(Devices) \cup Permutations(Regs)
IsChange(i) == ev[i].kind = "change"
IsMark(i) == ev[i].kind = "mark"
Targets(i) == IF IsMark(i) THEN DOMAIN ev[i].tg ELSE {}
\* What an event waits for: the events it follows and, for a mark, the changes it marks.
Deps(i) == ev[i].par \cup Targets(i)
\* A step is named by its token alone, whoever made its changes.
SameStep(a, b) == ev[a].step = ev[b].step
\* Requests are numbered by each device for itself: a change joins only a change made on the same
\* device. So it loses nothing to say that the first change a device ever makes serves request 1.
Reqs == 1..MaxReqs
FirstIsOne(d, q) == q = 1 \/ \E c \in Ids : IsChange(c) /\ ev[c].by = d

\* The stamp order. It is total, so `Top` is well defined on a set that is not empty.
Rank(i) == IF HashOrder = "same" THEN i ELSE MaxEvents + 1 - i
Before(a, b) == \/ ev[a].depth < ev[b].depth
                \/ ev[a].depth = ev[b].depth /\ Rank(a) < Rank(b)
Top(X) == CHOOSE m \in X : \A x \in X : x = m \/ Before(x, m)
Best(X) == IF X = {} THEN 0 ELSE Top(X)

(***************************************************************************)
(* The scene as a function of a set of events. This is the definition; the *)
(* Lean file Scene.lean proves its laws for sets of any size.              *)
(***************************************************************************)
MarksOn(S, c) == {m \in S : IsMark(m) /\ c \in DOMAIN ev[m].tg}
UndoLen(S, c) == IF Marks = "length" THEN Max({ev[m].tg[c] : m \in MarksOn(S, c)})
                 ELSE Cardinality(MarksOn(S, c))
Visible(S, c) == c \in S /\ IsChange(c) /\ UndoLen(S, c) % 2 = 0
Cands(S, r) == {c \in S : Visible(S, c) /\ r \in ev[c].regs}
\* Which change each register goes to, and the values that gives.
Shown(S) == [r \in Regs |-> Best(Cands(S, r))]
SceneOf(win) == [r \in Regs |-> IF win[r] = 0 THEN 0 ELSE ev[win[r]].val[r]]
Closed(S) == \A i \in S : Deps(i) \subseteq S
Heads(S) == {i \in S : \A j \in S : i \notin Deps(j)}
Rebuild(S) == [of |-> S,
               len |-> [c \in 1..MaxEvents |-> IF c \in Ids /\ IsChange(c) THEN UndoLen(S, c) ELSE 0],
               win |-> Shown(S)]

(***************************************************************************)
(* Working one event into a saved scene without reading the others, which  *)
(* is what the app does. `ShownIsFunction` says this never differs from    *)
(* `Rebuild`.                                                              *)
(***************************************************************************)
ApplyTo(m, e) ==
  IF IsChange(e)
  THEN LET NW(r) == LET w == m.win[r]
                    IN IF r \notin ev[e].regs THEN w
                       ELSE IF Winner = "arrival" THEN e
                       ELSE IF m.len[e] % 2 = 1 THEN w
                       ELSE IF w = 0 \/ Before(w, e) THEN e ELSE w
       IN [of |-> m.of \cup {e}, len |-> m.len, win |-> [r \in Regs |-> NW(r)]]
  ELSE LET T == DOMAIN ev[e].tg
           nl == [c \in 1..MaxEvents |->
                    IF c \notin T THEN m.len[c]
                    ELSE IF Marks = "length" THEN Max({m.len[c], ev[e].tg[c]})
                    ELSE m.len[c] + 1]
           flipped == {c \in T : m.len[c] % 2 # nl[c] % 2}
           back == {c \in flipped : nl[c] % 2 = 0 /\ c \in m.of}
           gone == {c \in flipped : nl[c] % 2 = 1}
           NewWin(r) ==
             IF m.win[r] \in gone
             THEN Best({c \in m.of : IsChange(c) /\ r \in ev[c].regs /\ nl[c] % 2 = 0})
             ELSE Best(({m.win[r]} \ {0}) \cup {c \in back : r \in ev[c].regs})
       IN [of |-> m.of \cup {e}, len |-> nl, win |-> [r \in Regs |-> NewWin(r)]]

(***************************************************************************)
(* What the buttons act on, as in Scene.lean (undoTargets, redoTargets).   *)
(***************************************************************************)
InScope(d, c) == Scope = "all" \/ ev[c].by = d
VisIn(d, S) == {c \in S : Visible(S, c) /\ InScope(d, c)}
\* Undo hides the visible changes of the step that made the newest one.
UndoTargets(d, S) ==
  IF VisIn(d, S) = {} THEN {} ELSE {c \in VisIn(d, S) : SameStep(c, Top(VisIn(d, S)))}
\* Mark `m` is what hides change `t` now.
Hides(S, m, t) == /\ m \in S /\ IsMark(m) /\ t \in DOMAIN ev[m].tg /\ t \in S
                  /\ ev[m].tg[t] = UndoLen(S, t) /\ UndoLen(S, t) % 2 = 1
Hiding(d, S) == {m \in S : IsMark(m) /\ \E t \in DOMAIN ev[m].tg : Hides(S, m, t) /\ InScope(d, t)}
\* The press that made mark `m` had seen every change in scope that counts now. This asks what the
\* press followed and never which of two events is later, so devices that hold the same events agree.
SawAll(d, S, m) == \A c \in VisIn(d, S) : c \in ev[m].anc
Redoable(d, S) == {m \in Hiding(d, S) : Fresh = "ignored" \/ SawAll(d, S, m)}
\* Redo shows again what the newest of those presses hides.
RedoTargets(d, S) ==
  IF Redoable(d, S) = {} THEN {}
  ELSE LET m == Top(Redoable(d, S)) IN {t \in DOMAIN ev[m].tg : Hides(S, m, t) /\ InScope(d, t)}

(***************************************************************************)
(* Making an event. It follows the newest events on the author's screen,   *)
(* is saved and is worked into the scene in one step.                      *)
(***************************************************************************)
Common(d, extra) ==
  LET par == Heads(IF Parents = "shown" THEN mat[d].of ELSE log[d])
      deps == par \cup extra
  IN [by |-> d,
      par |-> par,
      depth |-> 1 + Max({ev[p].depth : p \in par}),
      anc |-> deps \cup UNION {ev[p].anc : p \in deps},
      saw |-> mat[d].of]

\* The newest event on a device's screen, or 0.
Newest(d) == Best(mat[d].of)
\* A change of request `q` joins the step of the newest event when that is a change of `q` made here, and every other
\* event on the screen came before it. What another device made beside it ends the step.
Joins(d, q) == LET n == Newest(d)
               IN n # 0 /\ IsChange(n) /\ ev[n].by = d /\ ev[n].req = q /\ (Steps # "newest" => Heads(mat[d].of) = {n})
Unused(d) == [dev |-> d, n |-> IF Steps = "counter" THEN ctr[d] + 1 ELSE NewId]
\* What the device writes on a change of request `q`. `gest` is the true step, for the properties.
Named(d, q) ==
  [req |-> q,
   step |-> IF Steps = "request" THEN [dev |-> d, n |-> q]
            ELSE IF Joins(d, q) THEN ev[Newest(d)].step ELSE Unused(d),
   gest |-> IF Joins(d, q) THEN ev[Newest(d)].gest ELSE NewId]

Create(d, rec) ==
  /\ ev' = Append(ev, rec)
  /\ log' = [log EXCEPT ![d] = @ \cup {NewId}]
  \* The new event is read from ev'; the scene before it is the bound value m.
  /\ \E m \in {mat[d]}, e \in {NewId} : mat' = [mat EXCEPT ![d] = ApplyTo(m, e)']

\* A new step's name uses up a number (only with Steps = "counter").
Counted(d, joined) == IF Steps = "counter" /\ ~joined THEN [ctr EXCEPT ![d] = @ + 1] ELSE ctr
\* What landing a step does to what the properties speak of: the line of a device that worked alone
\* gets one more scene, or a new last scene when the change joined a step.
Landed(d, joined, kind) ==
  /\ armed' = [armed EXCEPT ![d] = [kind |-> kind, win |-> IF kind = "back" THEN mat[d].win ELSE Zero]]
  /\ line' = [line EXCEPT ![d] =
                IF ~alone[d] THEN @
                ELSE SubSeq(@, 1, IF joined THEN pos[d] - 1 ELSE pos[d]) \o <<mat'[d].win>>]
  /\ pos' = [pos EXCEPT ![d] = IF alone[d] /\ ~joined THEN @ + 1 ELSE @]

Change(d, r, q) ==
  /\ Len(ev) < MaxEvents /\ FirstIsOne(d, q)
  /\ Create(d, [kind |-> "change", regs |-> {r}, val |-> [x \in {r} |-> NewId]]
                 @@ Named(d, q) @@ Common(d, {}))
  /\ ctr' = Counted(d, Joins(d, q))
  /\ Landed(d, Joins(d, q), "change")
  /\ UNCHANGED <<queue, refused, left, alone, okRedo, okRewind, okFrame, okBack, okArrive>>

Undo(d) ==
  /\ left.undo > 0 /\ Len(ev) < MaxEvents
  /\ LET base == mat[d].of
         T == UndoTargets(d, base)
     IN /\ T # {}
        /\ Create(d, [kind |-> "mark", tg |-> [c \in T |-> UndoLen(base, c) + 1], hid |-> T]
                       @@ Common(d, T))
        \* A register whose value is not one of the hidden changes keeps its value.
        /\ okFrame' = (okFrame /\ \A r \in Regs : mat[d].win[r] \notin T => mat'[d].win[r] = mat[d].win[r])
  \* Undo straight after going back in a step of its own gives back the scene from before it.
  /\ okBack' = (okBack /\ (armed[d].kind = "back" => mat'[d].win = armed[d].win))
  /\ left' = [left EXCEPT !.undo = @ - 1]
  /\ armed' = [armed EXCEPT ![d] = [kind |-> "undo", win |-> mat[d].win]]
  /\ pos' = [pos EXCEPT ![d] = IF alone[d] THEN @ - 1 ELSE @]
  /\ UNCHANGED <<queue, refused, ctr, line, alone, okRedo, okRewind, okArrive>>

Redo(d) ==
  /\ left.redo > 0 /\ Len(ev) < MaxEvents
  /\ LET base == mat[d].of
         T == RedoTargets(d, base)
     IN /\ T # {}
        /\ Create(d, [kind |-> "mark", tg |-> [c \in T |-> UndoLen(base, c) + 1], hid |-> {}]
                       @@ Common(d, T))
  \* Redo straight after Undo gives back the scene from before the Undo.
  /\ okRedo' = (okRedo /\ (armed[d].kind = "undo" => mat'[d].win = armed[d].win))
  /\ left' = [left EXCEPT !.redo = @ - 1]
  /\ armed' = [armed EXCEPT ![d] = None]
  /\ pos' = [pos EXCEPT ![d] = IF alone[d] THEN @ + 1 ELSE @]
  /\ UNCHANGED <<queue, refused, ctr, line, alone, okRewind, okFrame, okBack, okArrive>>

\* Go back to an earlier version V within request `q`: one change writes V's values to the registers
\* that differ. The person's going back is a request of its own; an assistant's is part of its turn.
Rewind(d, q) ==
  /\ left.rewind > 0 /\ Len(ev) < MaxEvents /\ FirstIsOne(d, q)
  /\ \E V \in SUBSET mat[d].of :
       LET base == mat[d].of
           then == SceneOf(Shown(V))
           W == {r \in Regs : SceneOf(mat[d].win)[r] # then[r]}
           T == {c \in base : IsChange(c) /\ (Visible(base, c) # Visible(V, c))}
       IN /\ Closed(V)
          /\ IF Back = "change"
             THEN /\ W # {}
                  /\ Create(d, [kind |-> "change", regs |-> W, val |-> [r \in W |-> then[r]]]
                                 @@ Named(d, q) @@ Common(d, {}))
                  /\ ctr' = Counted(d, Joins(d, q))
                  /\ Landed(d, Joins(d, q), IF Joins(d, q) THEN "change" ELSE "back")
             ELSE /\ T # {}
                  /\ Create(d, [kind |-> "mark", tg |-> [c \in T |-> UndoLen(base, c) + 1],
                                 hid |-> {c \in T : Visible(base, c)}] @@ Common(d, T))
                  /\ UNCHANGED ctr
                  /\ Landed(d, FALSE, "back")
          /\ okRewind' = (okRewind /\ SceneOf(mat[d].win)' = then)
  /\ left' = [left EXCEPT !.rewind = @ - 1]
  /\ UNCHANGED <<queue, refused, alone, okRedo, okFrame, okBack, okArrive>>

\* An event made anywhere arrives.
Admit(d, e) ==
  /\ e \in Ids \ (log[d] \cup refused[d])
  /\ IF Admission = "arrival" \/ Deps(e) \subseteq log[d]
     THEN /\ log' = [log EXCEPT ![d] = @ \cup {e}]
          /\ queue' = [queue EXCEPT ![d] = @ \cup {e}]
          /\ UNCHANGED refused
     ELSE /\ Early = "forget"
          /\ refused' = [refused EXCEPT ![d] = @ \cup {e}]
          /\ UNCHANGED <<log, queue>>
  /\ UNCHANGED <<ev, mat, ctr, left, line, pos, alone, armed, okRedo, okRewind, okFrame, okBack, okArrive>>

\* A held event is worked into the scene, after the events it follows or marks.
Apply(d, e) ==
  /\ e \in queue[d]
  /\ Admission = "closed" => Deps(e) \subseteq mat[d].of
  /\ mat' = [mat EXCEPT ![d] = ApplyTo(@, e)]
  /\ queue' = [queue EXCEPT ![d] = @ \ {e}]
  /\ alone' = [alone EXCEPT ![d] = FALSE]
  /\ armed' = [armed EXCEPT ![d] = None]
  \* A change in scope that arrives turns Redo off, like one made here.
  /\ okArrive' = (okArrive /\ (IsChange(e) /\ InScope(d, e) => RedoTargets(d, mat'[d].of) = {}))
  /\ UNCHANGED <<ev, log, refused, ctr, left, line, pos, okRedo, okRewind, okFrame, okBack>>

\* The app starts with events L and saved scene m.
Restarted(d, L, m) ==
  IF Restart = "trust"
  THEN /\ mat' = [mat EXCEPT ![d] = m]
       /\ queue' = [queue EXCEPT ![d] = {}]
  ELSE IF m.of \subseteq L
  THEN /\ mat' = [mat EXCEPT ![d] = m]
       /\ queue' = [queue EXCEPT ![d] = L \ m.of]
  ELSE /\ mat' = [mat EXCEPT ![d] = Rebuild(L)]
       /\ queue' = [queue EXCEPT ![d] = {}]

\* The app is killed and started again. What was only in memory is gone.
Crash(d) ==
  /\ left.crashes > 0
  /\ Restarted(d, log[d], mat[d])
  /\ left' = [left EXCEPT !.crashes = @ - 1]
  /\ armed' = [armed EXCEPT ![d] = None]
  /\ UNCHANGED <<ev, log, refused, ctr, line, pos, alone, okRedo, okRewind, okFrame, okBack, okArrive>>

\* A backup is put back. The events and the saved scene may come from different moments.
Restore(d) ==
  /\ left.restores > 0
  /\ \E L \in SUBSET log[d], M \in SUBSET log[d], k \in 0..ctr[d] :
       /\ Closed(L) /\ Closed(M)
       /\ log' = [log EXCEPT ![d] = L]
       /\ Restarted(d, L, Rebuild(M))
       /\ ctr' = [ctr EXCEPT ![d] = k]
  /\ left' = [left EXCEPT !.restores = @ - 1]
  /\ armed' = [armed EXCEPT ![d] = None]
  /\ alone' = [alone EXCEPT ![d] = FALSE]
  /\ refused' = [refused EXCEPT ![d] = {}]
  /\ UNCHANGED <<ev, line, pos, okRedo, okRewind, okFrame, okBack, okArrive>>

Init ==
  /\ ev = <<>>
  /\ log = [d \in Devices |-> {}]
  /\ mat = [d \in Devices |-> [of |-> {}, len |-> [c \in 1..MaxEvents |-> 0], win |-> Zero]]
  /\ queue = [d \in Devices |-> {}]
  /\ refused = [d \in Devices |-> {}]
  /\ ctr = [d \in Devices |-> 0]
  /\ left = [undo |-> MaxUndo, redo |-> MaxRedo, rewind |-> MaxRewind,
             crashes |-> MaxCrashes, restores |-> MaxRestores]
  /\ line = [d \in Devices |-> <<Zero>>]
  /\ pos = [d \in Devices |-> 1]
  /\ alone = [d \in Devices |-> TRUE]
  /\ armed = [d \in Devices |-> None]
  /\ okRedo = TRUE /\ okRewind = TRUE /\ okFrame = TRUE /\ okBack = TRUE /\ okArrive = TRUE

Next ==
  \E d \in Devices :
    \/ \E q \in Reqs : (\E r \in Regs : Change(d, r, q)) \/ Rewind(d, q)
    \/ Undo(d) \/ Redo(d)
    \/ \E e \in 1..MaxEvents : Admit(d, e) \/ Apply(d, e)
    \/ Crash(d) \/ Restore(d)

Spec == Init /\ [][Next]_vars
\* Events keep arriving and being worked in. Nothing is assumed about people.
Fairness == \A d \in Devices : /\ WF_vars(\E e \in 1..MaxEvents : Admit(d, e))
                               /\ WF_vars(\E e \in 1..MaxEvents : Apply(d, e))
FairSpec == Spec /\ Fairness

(***************************************************************************)
(* Properties                                                              *)
(***************************************************************************)
TypeOK ==
  /\ Len(ev) <= MaxEvents
  /\ \A d \in Devices :
       /\ log[d] \subseteq Ids /\ queue[d] \subseteq log[d] /\ refused[d] \subseteq Ids
       /\ mat[d].of \subseteq Ids
       /\ ctr[d] \in 0..MaxEvents
       /\ pos[d] \in 1..Len(line[d])

\* A device never holds an event without the events it follows or marks.
ValidLogs == \A d \in Devices : Closed(log[d]) /\ Closed(mat[d].of)

\* The saved scene is the scene of the events it was worked out from, and what is not worked in yet is queued.
ShownIsFunction ==
  \A d \in Devices : /\ mat[d] = Rebuild(mat[d].of)
                     /\ mat[d].of \subseteq log[d]
                     /\ queue[d] = log[d] \ mat[d].of

\* Two devices that worked in the same events show the same scene.
SameEventsSameScene ==
  \A d1, d2 \in Devices : mat[d1].of = mat[d2].of => mat[d1].win = mat[d2].win

\* When the last presses about a change all hid it, it is hidden; when they all showed it, it shows.
\* So two devices that undo the same step at once undo it once.
UnanimousIntent ==
  \A d \in Devices : \A c \in mat[d].of :
    IsChange(c) =>
      LET S == mat[d].of
          on == MarksOn(S, c)
          last == {m \in on : \A n \in on : m \notin ev[n].anc}
      IN on # {} => /\ (\A m \in last : c \in ev[m].hid) => ~Visible(S, c)
                    /\ (\A m \in last : c \notin ev[m].hid) => Visible(S, c)

\* Changes that carry one step's name were made in one step.
StepsAreGestures ==
  \A a, b \in Ids : IsChange(a) /\ IsChange(b) /\ SameStep(a, b) => ev[a].gest = ev[b].gest

\* Nothing but a step's own changes follows one change of it and is followed by another.
StepsAreWhole ==
  \A x, z \in Ids : IsChange(x) /\ IsChange(z) /\ SameStep(x, z) =>
    \A y \in Ids : x \in ev[y].anc /\ y \in ev[z].anc => SameStep(x, y)

\* An event follows only what its author had on screen.
FollowsOnlyShown == \A e \in Ids : ev[e].anc \subseteq ev[e].saw

RedoUndoesUndo == okRedo
RewindIsExact == okRewind
UndoKeepsTheRest == okFrame
UndoUndoesGoingBack == okBack

\* Straight after a change in scope, made here or arriving from elsewhere, and straight after going
\* back, Redo is off.
ChangeClearsRedo ==
  /\ okArrive
  /\ \A d \in Devices : armed[d].kind \in {"change", "back"} => RedoTargets(d, mat[d].of) = {}

\* A device working alone sees Undo and Redo walk back and forth through the scenes its steps led
\* through, and the buttons are on exactly when there is somewhere to go.
LinearUndo ==
  \A d \in Devices :
    alone[d] => /\ mat[d].win = line[d][pos[d]]
                /\ (UndoTargets(d, mat[d].of) = {}) <=> (pos[d] = 1)
                /\ (RedoTargets(d, mat[d].of) = {}) <=> (pos[d] = Len(line[d]))

\* Every device comes to hold every event and to show the scene of all of them.
Settles == <>[](\A d \in Devices : log[d] = Ids /\ mat[d].of = Ids)
=============================================================================
