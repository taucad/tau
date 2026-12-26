---------------------------- MODULE SceneCommit ----------------------------
(***************************************************************************)
(* A person and several agents changing one Rev0 scene on one device, with *)
(* alternatives explored side by side. README.md beside this file says     *)
(* what is checked and maps each action to the code to come.               *)
(*                                                                         *)
(* A VIEW is a name for one version of the scene: the main one, or an      *)
(* alternative an agent explores. All views read one set of events, so     *)
(* what one view computed is there for the others.                         *)
(*                                                                         *)
(* An agent never writes to the scene. It looks at a view and PROPOSES     *)
(* registers to write, naming that view, the version it saw (`base`) and   *)
(* the registers its change depends on (`reads`). Some time later the      *)
(* device DECIDES the proposal in one step: it lands as one event on top   *)
(* of the view, or it is refused. It is refused when its author may not    *)
(* write there, when the view was closed, or when a register it read has   *)
(* another value now. The answer carries the new version, so the author    *)
(* sees its own change.                                                    *)
(*                                                                         *)
(* What an agent may do depends on its role. A VIEWER only looks. A        *)
(* BUILDER looks anywhere, starts alternatives and writes only in the ones *)
(* it started. An ADMIN may do what the person may, but its changes are    *)
(* still proposals that the device decides.                                *)
(*                                                                         *)
(* ADOPTING an alternative writes, as one event on the main view, the      *)
(* registers the alternative changed since it was forked, where the main   *)
(* view does not hold the same value already. Nothing else of the          *)
(* alternative enters the main view, so one Undo takes it back. The device *)
(* works out what to write at the moment it adopts, so nothing can change  *)
(* in between. With CARE it is refused when the main view now holds, for a *)
(* register the alternative changed or was worked out from, a value that   *)
(* is neither the one the alternative started from nor the alternative's   *)
(* own; without care the alternative's values win. Adopting an alternative *)
(* ends the work in it.                                                    *)
(*                                                                         *)
(* A view is CLOSED when the work in it ends. Nothing lands in it after    *)
(* that, and it can still be looked at and adopted.                        *)
(*                                                                         *)
(* A register here holds a value that names the event which first wrote    *)
(* it, so a value can be followed through an adoption.                     *)
(*                                                                         *)
(* Switches. The first value of each is the design; the others are         *)
(* mistakes that the properties must catch.                                *)
(*   Check    "reads":   refuse when a register the proposal read changed  *)
(*            "version": refuse when anything in the view changed          *)
(*            "none":    never refuse                                      *)
(*   Target   "named":   land in the view the proposal names               *)
(*            "front":   land in the view on the person's screen           *)
(*   Stale    "refuse":  answer a stale proposal at once                   *)
(*            "hold":    keep it until the view matches again              *)
(*   Grants   "checked": the device checks what the author may do          *)
(*            "ignored": it lands whatever is proposed                     *)
(*   Adoption "squash":  one event with the alternative's values           *)
(*            "union":   that event and every event of the alternative     *)
(*            "writes":  one event, and care looks only at the registers   *)
(*                       the alternative changed, not at what it read      *)
(*   Closing  "final":   a proposal to a closed view is refused            *)
(*            "ignored": it lands                                          *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS Person, Admins, Builders, Viewers, Regs, Views, Main,
          MaxEvents, MaxProposals,
          Check, Target, Stale, Grants, Adoption, Closing

VARIABLES ev,      \* every event ever landed, by id
          ver,     \* the version of each view: a set of events
          made,    \* the views that exist
          closed,  \* the views whose work has ended
          frozen,  \* the version a view had when it was closed
          owner,   \* who made each view
          forked,  \* the version a view started from
          front,   \* the view on the person's screen
          props,   \* the proposals that wait for their answer
          sent,    \* how many proposals were ever made
          \* The rest only records what happened, so that the properties can speak of it.
          okWrites, okRefusal, okAdopt, okUndo

vars == <<ev, ver, made, closed, frozen, owner, forked, front, props, sent,
          okWrites, okRefusal, okAdopt, okUndo>>

Agents == Admins \cup Builders \cup Viewers
Actors == {Person} \cup Agents
Ids == 1..Len(ev)
NewId == Len(ev) + 1
Max(S) == IF S = {} THEN 0 ELSE CHOOSE x \in S : \A y \in S : y <= x
Alike == Permutations(Regs) \cup Permutations(Views \ {Main}) \cup Permutations(Builders)
           \cup Permutations(Admins)
\* Room for one more event, counting one for each proposal that still waits for its answer.
Room == Len(ev) + Cardinality(props) < MaxEvents

\* The scene as a function of a set of events, as in SceneHistory without marks.
Before(a, b) == \/ ev[a].depth < ev[b].depth
                \/ ev[a].depth = ev[b].depth /\ a < b
Top(X) == CHOOSE m \in X : \A x \in X : x = m \/ Before(x, m)
Cands(S, r) == {c \in S : r \in ev[c].regs}
Val(S, r) == IF Cands(S, r) = {} THEN 0 ELSE ev[Top(Cands(S, r))].val[r]
Scene(S) == [r \in Regs |-> Val(S, r)]
Heads(S) == {i \in S : \A j \in S : i \notin ev[j].par}

\* What an actor may do in a view: look, fork, write, adopt (into this view) or close.
May(a, right, v) ==
  \/ a = Person
  \/ a \in Admins
  \/ right = "look"
  \/ a \in Builders /\ right = "fork"
  \/ a \in Builders /\ right \in {"write", "close"} /\ owner[v] = a

\* One event lands on top of view v. `note` only records what the properties speak of.
Land(a, right, asked, v, extra, W, vals, R, base, note) ==
  LET cur == ver[v]
      par == Heads(cur) \cup Heads(extra)
  IN /\ ev' = Append(ev, [by |-> a, right |-> right, asked |-> asked, in |-> v, par |-> par,
                          depth |-> 1 + Max({ev[p].depth : p \in par}),
                          regs |-> W, val |-> vals, reads |-> R, base |-> base, on |-> cur,
                          note |-> note])
     /\ ver' = [ver EXCEPT ![v] = cur \cup extra \cup {NewId}]
Plain == [careful |-> FALSE]

\* The author of a landed change sees it: the registers it wrote hold its values.
WritesShow(v, extra, W, vals) ==
  \E S \in {ver[v] \cup extra \cup {NewId}} :
    okWrites' = (okWrites /\ \A r \in W : Val(S, r)' = vals[r])

\* An agent looks at view v and proposes a change to it.
Propose(a, v, R, W) ==
  /\ a \in Agents /\ v \in made /\ W # {}
  /\ sent < MaxProposals /\ Room
  /\ [by |-> a, view |-> v, base |-> ver[v], reads |-> R, writes |-> W] \notin props
  /\ props' = props \cup {[by |-> a, view |-> v, base |-> ver[v], reads |-> R, writes |-> W]}
  /\ sent' = sent + 1
  /\ UNCHANGED <<ev, ver, made, closed, frozen, owner, forked, front, okWrites, okRefusal, okAdopt, okUndo>>

Changed(p, cur) == \E r \in p.reads : Val(cur, r) # Val(p.base, r)
IsStale(p, cur) ==
  CASE Check = "reads" -> Changed(p, cur)
    [] Check = "version" -> cur # p.base
    [] OTHER -> FALSE

Decide(p) ==
  /\ p \in props
  /\ LET v == IF Target = "named" THEN p.view ELSE front
         cur == ver[v]
     IN IF \/ Grants = "checked" /\ ~May(p.by, "write", p.view)
           \/ Closing = "final" /\ p.view \in closed
        THEN UNCHANGED <<ev, ver, okWrites, okRefusal>>
        ELSE IF IsStale(p, cur)
        THEN /\ Stale = "refuse"
             \* A proposal is refused as stale only when a register it read really changed.
             /\ okRefusal' = (okRefusal /\ Changed(p, cur))
             /\ UNCHANGED <<ev, ver, okWrites>>
        ELSE /\ Land(p.by, "write", p.view, v, {}, p.writes, [r \in p.writes |-> NewId], p.reads, p.base,
                     Plain)
             /\ WritesShow(v, {}, p.writes, [r \in p.writes |-> NewId])
             /\ UNCHANGED okRefusal
  /\ props' = props \ {p}
  /\ UNCHANGED <<made, closed, frozen, owner, forked, front, sent, okAdopt, okUndo>>

\* The person changes what is on their screen. It lands at once: they saw the newest version.
Edit(W) ==
  /\ W # {} /\ Room
  /\ Land(Person, "write", front, front, {}, W, [r \in W |-> NewId], W, ver[front], Plain)
  /\ WritesShow(front, {}, W, [r \in W |-> NewId])
  /\ UNCHANGED <<made, closed, frozen, owner, forked, front, props, sent, okRefusal, okAdopt, okUndo>>

\* An alternative starts as a copy of a view's version. Nothing is copied: it is a second name.
Fork(a, v, x) ==
  /\ v \in made /\ x \in Views \ made /\ May(a, "fork", v)
  /\ made' = made \cup {x}
  /\ ver' = [ver EXCEPT ![x] = ver[v]]
  /\ owner' = [owner EXCEPT ![x] = a]
  /\ forked' = [forked EXCEPT ![x] = ver[v]]
  /\ UNCHANGED <<ev, closed, frozen, front, props, sent, okWrites, okRefusal, okAdopt, okUndo>>

\* The person puts another view on their screen.
Show(v) ==
  /\ v \in made \ closed /\ v # front
  /\ front' = v
  /\ UNCHANGED <<ev, ver, made, closed, frozen, owner, forked, props, sent, okWrites, okRefusal, okAdopt, okUndo>>

\* The work in an alternative ends. Proposals to it that still wait will be refused.
Close(a, x) ==
  /\ x \in made \ (closed \cup {Main}) /\ x # front
  /\ May(a, "close", x)
  /\ closed' = closed \cup {x}
  /\ frozen' = [frozen EXCEPT ![x] = ver[x]]
  /\ UNCHANGED <<ev, ver, made, owner, forked, front, props, sent, okWrites, okRefusal, okAdopt, okUndo>>

\* The registers that the events of alternative x were worked out from.
ReadBy(x) == UNION {ev[e].reads : e \in ver[x] \ forked[x]}

\* The person, or an admin, takes alternative x into the main view, and the work in x ends.
Adopt(a, x, careful) ==
  /\ x \in made \ {Main} /\ Room
  /\ Grants = "checked" => May(a, "adopt", Main)
  /\ LET F == forked[x]
         start == Scene(F)
         theirs == Scene(ver[x])
         ours == Scene(ver[Main])
         touched == {r \in Regs : theirs[r] # start[r]}
         W == {r \in touched : ours[r] # theirs[r]}
         depends == IF Adoption = "writes" THEN touched ELSE touched \cup ReadBy(x)
         extra == IF Adoption = "union" THEN ver[x] ELSE {}
         S == ver[Main] \cup extra \cup {NewId}
     IN /\ W # {}
        /\ careful => \A r \in depends : ours[r] \in {start[r], theirs[r]}
        /\ Land(a, "adopt", Main, Main, extra, W, [r \in W |-> theirs[r]], {}, F,
                [careful |-> careful, took |-> ver[x] \ F, start |-> start, theirs |-> theirs, ours |-> ours])
        \* Afterwards the main view has the alternative's values where it changed, and its own elsewhere.
        /\ \E T \in {S} : okAdopt' = (okAdopt /\ \A r \in Regs :
                                        Val(T, r)' = IF r \in touched THEN theirs[r] ELSE ours[r])
        \* Hiding the one adoption event gives back the scene from before it.
        /\ \E T \in {S \ {NewId}} : okUndo' = (okUndo /\ \A r \in Regs : Val(T, r)' = ours[r])
  /\ closed' = closed \cup {x}
  /\ frozen' = [frozen EXCEPT ![x] = IF x \in closed THEN @ ELSE ver[x]]
  /\ front' = IF front = x THEN Main ELSE front
  /\ UNCHANGED <<made, owner, forked, props, sent, okWrites, okRefusal>>

Init ==
  /\ ev = <<>>
  /\ ver = [v \in Views |-> {}]
  /\ made = {Main}
  /\ closed = {}
  /\ frozen = [v \in Views |-> {}]
  /\ owner = [v \in Views |-> Person]
  /\ forked = [v \in Views |-> {}]
  /\ front = Main
  /\ props = {}
  /\ sent = 0
  /\ okWrites = TRUE /\ okRefusal = TRUE /\ okAdopt = TRUE /\ okUndo = TRUE

Next ==
  \/ \E a \in Agents, v \in Views, R \in SUBSET Regs, W \in SUBSET Regs : Propose(a, v, R, W)
  \/ \E p \in props : Decide(p)
  \/ \E W \in SUBSET Regs : Edit(W)
  \/ \E a \in Actors, v \in Views, x \in Views : Fork(a, v, x)
  \/ \E v \in Views : Show(v)
  \/ \E a \in Actors, x \in Views : Close(a, x)
  \/ \E a \in Actors, x \in Views, careful \in BOOLEAN : Adopt(a, x, careful)

Spec == Init /\ [][Next]_vars
\* The device answers every proposal. Nothing is assumed about people or agents.
FairSpec == Spec /\ WF_vars(\E p \in props : Decide(p))

(***************************************************************************)
(* Properties                                                              *)
(***************************************************************************)
TypeOK ==
  /\ Len(ev) <= MaxEvents /\ sent <= MaxProposals /\ Cardinality(props) <= sent
  /\ Main \in made /\ made \subseteq Views /\ front \in made \ closed
  /\ closed \subseteq made \ {Main}
  /\ \A v \in Views : ver[v] \subseteq Ids /\ forked[v] \subseteq ver[v]
  /\ \A p \in props : p.view \in made /\ p.base \subseteq ver[p.view]

\* No lost update: when a change landed, every register it had read still held the value it read.
NoStaleRead == \A e \in Ids : \A r \in ev[e].reads : Val(ev[e].base, r) = Val(ev[e].on, r)

\* A change lands in the view its author named, whatever is on the screen.
LandsWhereAsked == \A e \in Ids : ev[e].in = ev[e].asked

\* Every change was made by someone allowed to make it there.
OnlyPermitted == \A e \in Ids : May(ev[e].by, ev[e].right, ev[e].in)

\* Nothing lands in a view after it was closed.
ClosedIsFinal == \A v \in closed : ver[v] = frozen[v]

NoFalseRefusal == okRefusal

\* A view holds what it started from and what landed in it, and nothing else.
Isolated == \A v \in made : ver[v] = forked[v] \cup {e \in Ids : ev[e].in = v}

ReadYourWrites == okWrites
AdoptIsExact == okAdopt
OneUndoRevertsAdoption == okUndo

\* An adoption with care landed only when the main view still held, for every register the alternative
\* changed or was worked out from, the value the alternative started from or the alternative's own.
CarefulIsFresh ==
  \A a \in Ids : ev[a].note.careful =>
    \A r \in Regs :
      (\/ ev[a].note.theirs[r] # ev[a].note.start[r]
       \/ \E e \in ev[a].note.took : r \in ev[e].reads)
        => ev[a].note.ours[r] \in {ev[a].note.start[r], ev[a].note.theirs[r]}

\* Every proposal gets its answer.
Decided == <>[](props = {})
=============================================================================
