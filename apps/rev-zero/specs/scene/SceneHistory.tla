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
(* Several changes made in one step (one request to the assistant) share   *)
(* `by` and `step` and are undone together. Going back to an earlier       *)
(* version (REWIND) is one change that writes that version's values to     *)
(* the registers that differ, so it is a step like any other and one Undo  *)
(* takes it back.                                                          *)
(*                                                                         *)
(* A device keeps the events it holds (`log`), the scene it has worked out *)
(* from some of them (`mat`, which is saved), and the events it holds but  *)
(* has not worked in yet (`queue`, lost when the app is killed). Any event *)
(* ever made may arrive at any device at any time, in any order, more than *)
(* once or never.                                                          *)
(*                                                                         *)
(* Switches. The first value of each is the design; the others are         *)
(* mistakes that the properties must catch.                                *)
(*   Admission "closed":  take an event when all it follows is held        *)
(*             "arrival": take every event as it arrives                   *)
(*   Winner    "stamp":   a register goes to the later stamp               *)
(*             "arrival": a register goes to the change that arrived last  *)
(*   Marks     "length":  a mark gives lengths, and the greatest counts    *)
(*             "toggle":  every mark flips its changes                     *)
(*   Restart   "check":   after a restart, compare the saved scene with    *)
(*                        the events held, then catch up or work it out    *)
(*                        again                                            *)
(*             "trust":   use the saved scene as it is                     *)
(*   Steps     "fresh":   a step gets a name nobody used before            *)
(*             "counter": a step gets the device's next number             *)
(*   Parents   "shown":   an event follows what its author had on screen   *)
(*             "held":    an event follows everything the device holds     *)
(*   Early     "retry":   an event that came too early can come again      *)
(*             "forget":  it is remembered as refused                      *)
(*   Fresh     "checked": Redo is off once a newer change is on screen     *)
(*             "ignored": Redo stays on                                    *)
(*   Back      "change":  going back is one change with the old values     *)
(*             "mark":    it is one mark that flips the changes that       *)
(*                        differ                                           *)
(* Scope and HashOrder are not mistakes. Scope "own" makes the buttons act *)
(* on the device's own changes only. HashOrder "reverse" gives later       *)
(* events smaller hashes, because a hash says nothing about time.          *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS Devices, Regs,
          MaxEvents, MaxUndo, MaxRedo, MaxRewind, MaxCrashes, MaxRestores,
          Admission, Winner, Marks, Restart, Steps, Parents, Early, Fresh, Back,
          Scope, HashOrder

VARIABLES ev,       \* every event ever made, by id
          log,      \* the events each device holds
          mat,      \* the scene each device has worked out, and from which events
          queue,    \* events held but not worked in yet
          refused,  \* events a device will not take (only with Early = "forget")
          open,     \* the first event of the step a device is in the middle of, or 0
          ctr,      \* a saved counter (only with Steps = "counter")
          left,     \* how many of each button press and misfortune may still happen
          \* The rest only records what happened, so that the properties can speak of it.
          line,     \* for a device that worked alone: the scenes its steps led through
          pos,      \* and where it stands among them
          alone,
          armed,    \* what a device did last, and the scene before it
          okRedo, okRewind, okFrame, okBack

vars == <<ev, log, mat, queue, refused, open, ctr, left,
          line, pos, alone, armed, okRedo, okRewind, okFrame, okBack>>

Ids == 1..Len(ev)
NewId == Len(ev) + 1
Max(S) == IF S = {} THEN 0 ELSE CHOOSE x \in S : \A y \in S : y <= x
Zero == [r \in Regs |-> 0]
None == [kind |-> "none", win |-> Zero]
Alike == Permutations(Devices) \cup Permutations(Regs)

IsChange(i) == ev[i].kind = "change"
IsMark(i) == ev[i].kind = "mark"
Targets(i) == IF IsMark(i) THEN DOMAIN ev[i].tg ELSE {}
Deps(i) == ev[i].par \cup Targets(i)
SameStep(a, b) == ev[a].by = ev[b].by /\ ev[a].step = ev[b].step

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
\* Redo shows again what the newest hiding mark hides, unless a newer change is on screen.
RedoTargets(d, S) ==
  IF Hiding(d, S) = {} THEN {}
  ELSE LET m == Top(Hiding(d, S))
       IN IF Fresh = "ignored" \/ VisIn(d, S) = {} \/ Before(Top(VisIn(d, S)), m)
          THEN {t \in DOMAIN ev[m].tg : Hides(S, m, t) /\ InScope(d, t)}
          ELSE {}

(***************************************************************************)
(* Making an event. It follows the newest events on the author's screen,   *)
(* is saved and is worked into the scene in one step.                      *)
(***************************************************************************)
Common(d, first, extra) ==
  LET par == Heads(IF Parents = "shown" THEN mat[d].of ELSE log[d])
      deps == par \cup extra
  IN [by |-> d,
      step |-> IF first # NewId THEN ev[first].step
               ELSE IF Steps = "fresh" THEN NewId ELSE ctr[d] + 1,
      gest |-> IF first # NewId THEN ev[first].gest ELSE NewId,  \* the true step, for the properties
      par |-> par,
      depth |-> 1 + Max({ev[p].depth : p \in par}),
      anc |-> deps \cup UNION {ev[p].anc : p \in deps},
      saw |-> mat[d].of]

Create(d, first, rec) ==
  /\ ev' = Append(ev, rec)
  /\ log' = [log EXCEPT ![d] = @ \cup {NewId}]
  \* The new event is read from ev'; the scene before it is the bound value m.
  /\ \E m \in {mat[d]}, e \in {NewId} : mat' = [mat EXCEPT ![d] = ApplyTo(m, e)']
  /\ ctr' = IF first = NewId /\ Steps = "counter" THEN [ctr EXCEPT ![d] = @ + 1] ELSE ctr

Change(d, r, cont) ==
  /\ Len(ev) < MaxEvents
  /\ cont => open[d] # 0
  /\ LET first == IF cont THEN open[d] ELSE NewId
     IN /\ Create(d, first, [kind |-> "change", regs |-> {r}, val |-> [x \in {r} |-> NewId]]
                              @@ Common(d, first, {}))
        /\ open' = [open EXCEPT ![d] = first]
  /\ armed' = [armed EXCEPT ![d] = [kind |-> "change", win |-> Zero]]
  /\ line' = [line EXCEPT ![d] =
                IF ~alone[d] THEN @
                ELSE SubSeq(@, 1, IF cont THEN pos[d] - 1 ELSE pos[d]) \o <<mat'[d].win>>]
  /\ pos' = [pos EXCEPT ![d] = IF alone[d] /\ ~cont THEN @ + 1 ELSE @]
  /\ UNCHANGED <<queue, refused, left, alone, okRedo, okRewind, okFrame, okBack>>

Undo(d) ==
  /\ left.undo > 0 /\ Len(ev) < MaxEvents
  /\ LET base == mat[d].of
         T == UndoTargets(d, base)
     IN /\ T # {}
        /\ Create(d, NewId, [kind |-> "mark", tg |-> [c \in T |-> UndoLen(base, c) + 1], hid |-> T]
                             @@ Common(d, NewId, T))
        \* A register whose value is not one of the hidden changes keeps its value.
        /\ okFrame' = (okFrame /\ \A r \in Regs : mat[d].win[r] \notin T => mat'[d].win[r] = mat[d].win[r])
  \* Undo straight after going back gives back the scene from before it.
  /\ okBack' = (okBack /\ (armed[d].kind = "back" => mat'[d].win = armed[d].win))
  /\ left' = [left EXCEPT !.undo = @ - 1]
  /\ open' = [open EXCEPT ![d] = 0]
  /\ armed' = [armed EXCEPT ![d] = [kind |-> "undo", win |-> mat[d].win]]
  /\ pos' = [pos EXCEPT ![d] = IF alone[d] THEN @ - 1 ELSE @]
  /\ UNCHANGED <<queue, refused, line, alone, okRedo, okRewind>>

Redo(d) ==
  /\ left.redo > 0 /\ Len(ev) < MaxEvents
  /\ LET base == mat[d].of
         T == RedoTargets(d, base)
     IN /\ T # {}
        /\ Create(d, NewId, [kind |-> "mark", tg |-> [c \in T |-> UndoLen(base, c) + 1], hid |-> {}]
                             @@ Common(d, NewId, T))
  \* Redo straight after Undo gives back the scene from before the Undo.
  /\ okRedo' = (okRedo /\ (armed[d].kind = "undo" => mat'[d].win = armed[d].win))
  /\ left' = [left EXCEPT !.redo = @ - 1]
  /\ open' = [open EXCEPT ![d] = 0]
  /\ armed' = [armed EXCEPT ![d] = None]
  /\ pos' = [pos EXCEPT ![d] = IF alone[d] THEN @ + 1 ELSE @]
  /\ UNCHANGED <<queue, refused, line, alone, okRewind, okFrame, okBack>>

\* Go back to an earlier version V: one change writes V's values to the registers that differ.
Rewind(d) ==
  /\ left.rewind > 0 /\ Len(ev) < MaxEvents
  /\ \E V \in SUBSET mat[d].of :
       LET base == mat[d].of
           then == SceneOf(Shown(V))
           W == {r \in Regs : SceneOf(mat[d].win)[r] # then[r]}
           T == {c \in base : IsChange(c) /\ (Visible(base, c) # Visible(V, c))}
       IN /\ Closed(V)
          /\ IF Back = "change"
             THEN /\ W # {}
                  /\ Create(d, NewId, [kind |-> "change", regs |-> W, val |-> [r \in W |-> then[r]]]
                                        @@ Common(d, NewId, {}))
             ELSE /\ T # {}
                  /\ Create(d, NewId, [kind |-> "mark", tg |-> [c \in T |-> UndoLen(base, c) + 1],
                                        hid |-> {c \in T : Visible(base, c)}] @@ Common(d, NewId, T))
          /\ okRewind' = (okRewind /\ SceneOf(mat[d].win)' = then)
  /\ left' = [left EXCEPT !.rewind = @ - 1]
  /\ open' = [open EXCEPT ![d] = 0]
  /\ armed' = [armed EXCEPT ![d] = [kind |-> "back", win |-> mat[d].win]]
  \* For a device that worked alone, going back is one more step on its line.
  /\ line' = [line EXCEPT ![d] = IF ~alone[d] THEN @ ELSE SubSeq(@, 1, pos[d]) \o <<mat'[d].win>>]
  /\ pos' = [pos EXCEPT ![d] = IF alone[d] THEN @ + 1 ELSE @]
  /\ UNCHANGED <<queue, refused, alone, okRedo, okFrame, okBack>>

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
  /\ UNCHANGED <<ev, mat, open, ctr, left, line, pos, alone, armed, okRedo, okRewind, okFrame, okBack>>

\* A held event is worked into the scene, after the events it follows.
Apply(d, e) ==
  /\ e \in queue[d]
  /\ Admission = "closed" => Deps(e) \subseteq mat[d].of
  /\ mat' = [mat EXCEPT ![d] = ApplyTo(@, e)]
  /\ queue' = [queue EXCEPT ![d] = @ \ {e}]
  /\ alone' = [alone EXCEPT ![d] = FALSE]
  /\ armed' = [armed EXCEPT ![d] = None]
  /\ UNCHANGED <<ev, log, refused, open, ctr, left, line, pos, okRedo, okRewind, okFrame, okBack>>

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
  /\ open' = [open EXCEPT ![d] = 0]
  /\ armed' = [armed EXCEPT ![d] = None]
  /\ UNCHANGED <<ev, log, refused, ctr, line, pos, alone, okRedo, okRewind, okFrame, okBack>>

\* A backup is put back. The events and the saved scene may come from different moments.
Restore(d) ==
  /\ left.restores > 0
  /\ \E L \in SUBSET log[d], M \in SUBSET log[d], k \in 0..ctr[d] :
       /\ Closed(L) /\ Closed(M)
       /\ log' = [log EXCEPT ![d] = L]
       /\ Restarted(d, L, Rebuild(M))
       /\ ctr' = [ctr EXCEPT ![d] = k]
  /\ left' = [left EXCEPT !.restores = @ - 1]
  /\ open' = [open EXCEPT ![d] = 0]
  /\ armed' = [armed EXCEPT ![d] = None]
  /\ alone' = [alone EXCEPT ![d] = FALSE]
  /\ refused' = [refused EXCEPT ![d] = {}]
  /\ UNCHANGED <<ev, line, pos, okRedo, okRewind, okFrame, okBack>>

Init ==
  /\ ev = <<>>
  /\ log = [d \in Devices |-> {}]
  /\ mat = [d \in Devices |-> [of |-> {}, len |-> [c \in 1..MaxEvents |-> 0], win |-> Zero]]
  /\ queue = [d \in Devices |-> {}]
  /\ refused = [d \in Devices |-> {}]
  /\ open = [d \in Devices |-> 0]
  /\ ctr = [d \in Devices |-> 0]
  /\ left = [undo |-> MaxUndo, redo |-> MaxRedo, rewind |-> MaxRewind,
             crashes |-> MaxCrashes, restores |-> MaxRestores]
  /\ line = [d \in Devices |-> <<Zero>>]
  /\ pos = [d \in Devices |-> 1]
  /\ alone = [d \in Devices |-> TRUE]
  /\ armed = [d \in Devices |-> None]
  /\ okRedo = TRUE /\ okRewind = TRUE /\ okFrame = TRUE /\ okBack = TRUE

Next ==
  \E d \in Devices :
    \/ \E r \in Regs, cont \in BOOLEAN : Change(d, r, cont)
    \/ Undo(d) \/ Redo(d) \/ Rewind(d)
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
       /\ open[d] \in 0..MaxEvents /\ ctr[d] \in 0..MaxEvents
       /\ pos[d] \in 1..Len(line[d])

\* A device never holds an event without the events it follows.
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

\* Events that carry one step's name were made in one step.
StepsAreGestures == \A a, b \in Ids : SameStep(a, b) => ev[a].gest = ev[b].gest

\* An event follows only what its author had on screen.
FollowsOnlyShown == \A e \in Ids : ev[e].anc \subseteq ev[e].saw

RedoUndoesUndo == okRedo
RewindIsExact == okRewind
UndoKeepsTheRest == okFrame
UndoUndoesGoingBack == okBack

\* Straight after a change, and straight after going back, Redo is off.
ChangeClearsRedo ==
  \A d \in Devices : armed[d].kind \in {"change", "back"} => RedoTargets(d, mat[d].of) = {}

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
