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
(* What an agent may do is a TABLE OF RIGHTS that the device keeps: for an *)
(* agent, a right (fork, write or close) and a view. Everyone may look.    *)
(* The person may do everything. The table is set by whoever starts an     *)
(* agent and can change at any time: an agent that is stopped loses its    *)
(* rights while its proposal still waits. The one thing an agent's own     *)
(* call adds is its rights over an alternative it starts.                  *)
(* The device reads the table at the moment it decides. Three presets are  *)
(* the roles of the design: a VIEWER has no right, a BUILDER may fork      *)
(* anywhere and gets the rights to write in and to close each alternative  *)
(* it starts, and an ADMIN has every right. An admin's changes are still   *)
(* proposals that the device decides.                                      *)
(*                                                                         *)
(* TAKING an alternative IN (adopting it) writes, as one event on a target *)
(* view, the registers the alternative changed since it was forked, where  *)
(* the target does not hold the same value already. The target is the main *)
(* view or another alternative. Nothing else of the alternative enters the *)
(* target, so one Undo takes it back. The device works out what to write   *)
(* at the moment it adopts, so nothing can change in between. It needs the *)
(* right to write in the target and the right to close the alternative,    *)
(* because adopting an alternative ends the work in it. With CARE it is    *)
(* refused when the target now holds, for a register the alternative       *)
(* changed or was worked out from, a value that is neither the one the     *)
(* alternative started from nor the alternative's own. Without care the    *)
(* alternative's values win, and only the person may ask for that. The one *)
(* event keeps, as its reads, what the alternative was worked out from, so *)
(* that care still asks for it when the target is itself taken in later.   *)
(*                                                                         *)
(* A view is CLOSED when the work in it ends. Nothing lands in it after    *)
(* that, not even the person's own edit, and it can still be looked at,    *)
(* forked and adopted. The main view is never closed.                      *)
(*                                                                         *)
(* A register here holds a value that names the event which first wrote    *)
(* it, so a value can be followed through an adoption.                     *)
(*                                                                         *)
(* Switches. The first value of each is the design; the others are         *)
(* mistakes that the properties must catch.                                *)
(*   Check    "reads":    refuse when a register the proposal read changed *)
(*            "version":  refuse when anything in the view changed         *)
(*            "none":     never refuse                                     *)
(*   Target   "named":    land in the view the proposal names              *)
(*            "front":    land in the view on the person's screen          *)
(*   Stale    "refuse":   answer a stale proposal at once                  *)
(*            "hold":     keep it until the view matches again             *)
(*   Grants   "checked":  the device reads the table of rights when it     *)
(*                        decides                                          *)
(*            "proposed": it uses what the table said when the proposal    *)
(*                        was made                                         *)
(*            "ignored":  it lands whatever is proposed                    *)
(*   Adoption "squash":   one event with the alternative's values          *)
(*            "union":    that event and every event of the alternative    *)
(*            "writes":   one event, and care looks only at the registers  *)
(*                        the alternative changed, not at what it read     *)
(*            "forgets":  one event that does not keep what the            *)
(*                        alternative read, so care misses it when the     *)
(*                        target is itself taken in later                  *)
(*   Closing  "final":    a proposal to a closed view is refused           *)
(*            "ignored":  it lands                                         *)
(*   Insist   "person":   only the person takes an alternative in without  *)
(*                        care                                             *)
(*            "anyone":   an agent may too                                 *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS Person, Admins, Builders, Viewers, Regs, Views, Main,
          MaxEvents, MaxProposals, MaxGrants,
          Check, Target, Stale, Grants, Adoption, Closing, Insist

VARIABLES ev,      \* every event ever landed, by id
          ver,     \* the version of each view: a set of events
          made,    \* the views that exist
          closed,  \* the views whose work has ended
          frozen,  \* the version a view had when it was closed
          forked,  \* the version a view started from
          front,   \* the view on the person's screen
          props,   \* the proposals that wait for their answer
          sent,    \* how many proposals were ever made
          rights,  \* the table of rights: agent, right, view
          regrant, \* how many times the table may still be changed from outside
          \* The rest only records what happened, so that the properties can speak of it.
          okWrites, okRefusal, okAdopt, okUndo

vars == <<ev, ver, made, closed, frozen, forked, front, props, sent, rights, regrant,
          okWrites, okRefusal, okAdopt, okUndo>>

Agents == Admins \cup Builders \cup Viewers
Actors == {Person} \cup Agents
Granted == {"fork", "write", "close"}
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

\* What an actor may do in a view now: look, fork, write or close. Taking an alternative in is a write
\* in the target and the closing of the alternative.
May(a, right, v) ==
  \/ a = Person
  \/ right = "look"
  \/ <<a, right, v>> \in rights

\* The three roles of the design, as the table a device starts with.
Preset == {<<a, r, v>> : a \in Admins, r \in Granted, v \in Views}
            \cup {<<a, "fork", v>> : a \in Builders, v \in Views}

\* One event lands on top of view v. `ok` says whether the table of rights allowed it at this moment, and
\* `note` only records what the properties speak of.
Land(a, right, asked, v, extra, W, vals, R, base, ok, note) ==
  LET cur == ver[v]
      par == Heads(cur) \cup Heads(extra)
  IN /\ ev' = Append(ev, [by |-> a, right |-> right, asked |-> asked, in |-> v, par |-> par,
                          depth |-> 1 + Max({ev[p].depth : p \in par}),
                          regs |-> W, val |-> vals, reads |-> R, base |-> base, on |-> cur,
                          allowed |-> ok, note |-> note])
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
  /\ LET p == [by |-> a, view |-> v, base |-> ver[v], reads |-> R, writes |-> W,
               may |-> May(a, "write", v)]
     IN /\ p \notin props
        /\ props' = props \cup {p}
  /\ sent' = sent + 1
  /\ UNCHANGED <<ev, ver, made, closed, frozen, forked, front, rights, regrant,
                 okWrites, okRefusal, okAdopt, okUndo>>

Changed(p, cur) == \E r \in p.reads : Val(cur, r) # Val(p.base, r)
IsStale(p, cur) ==
  CASE Check = "reads" -> Changed(p, cur)
    [] Check = "version" -> cur # p.base
    [] OTHER -> FALSE

Decide(p) ==
  /\ p \in props
  /\ LET v == IF Target = "named" THEN p.view ELSE front
         cur == ver[v]
         allowed == CASE Grants = "checked" -> May(p.by, "write", p.view)
                      [] Grants = "proposed" -> p.may
                      [] OTHER -> TRUE
     IN IF \/ ~allowed
           \/ Closing = "final" /\ p.view \in closed
        THEN UNCHANGED <<ev, ver, okWrites, okRefusal>>
        ELSE IF IsStale(p, cur)
        THEN /\ Stale = "refuse"
             \* A proposal is refused as stale only when a register it read really changed.
             /\ okRefusal' = (okRefusal /\ Changed(p, cur))
             /\ UNCHANGED <<ev, ver, okWrites>>
        ELSE /\ Land(p.by, "write", p.view, v, {}, p.writes, [r \in p.writes |-> NewId], p.reads, p.base,
                     May(p.by, "write", v), Plain)
             /\ WritesShow(v, {}, p.writes, [r \in p.writes |-> NewId])
             /\ UNCHANGED okRefusal
  /\ props' = props \ {p}
  /\ UNCHANGED <<made, closed, frozen, forked, front, sent, rights, regrant, okAdopt, okUndo>>

\* The person changes what is on their screen. It lands at once: they saw the newest version. A closed
\* view takes no edit either.
Edit(W) ==
  /\ W # {} /\ Room
  /\ Closing = "final" => front \notin closed
  /\ Land(Person, "write", front, front, {}, W, [r \in W |-> NewId], W, ver[front], TRUE, Plain)
  /\ WritesShow(front, {}, W, [r \in W |-> NewId])
  /\ UNCHANGED <<made, closed, frozen, forked, front, props, sent, rights, regrant,
                 okRefusal, okAdopt, okUndo>>

\* An alternative starts as a copy of a view's version. Nothing is copied: it is a second name. An agent
\* that starts one may write in it and close it.
Fork(a, v, x) ==
  /\ v \in made /\ x \in Views \ made /\ May(a, "fork", v)
  /\ made' = made \cup {x}
  /\ ver' = [ver EXCEPT ![x] = ver[v]]
  /\ forked' = [forked EXCEPT ![x] = ver[v]]
  /\ rights' = IF a \in Agents THEN rights \cup {<<a, "write", x>>, <<a, "close", x>>} ELSE rights
  /\ UNCHANGED <<ev, closed, frozen, front, props, sent, regrant, okWrites, okRefusal, okAdopt, okUndo>>

\* Whoever started an agent gives it a right or takes one away: a worker gets the right to write in the
\* alternative of the thread that started it, or an agent is stopped. Never the agent itself.
Grant(a, right, v) ==
  /\ regrant > 0 /\ a \in Agents /\ right \in Granted /\ v \in made
  /\ <<a, right, v>> \notin rights
  /\ rights' = rights \cup {<<a, right, v>>}
  /\ regrant' = regrant - 1
  /\ UNCHANGED <<ev, ver, made, closed, frozen, forked, front, props, sent,
                 okWrites, okRefusal, okAdopt, okUndo>>

Revoke(a, right, v) ==
  /\ regrant > 0 /\ <<a, right, v>> \in rights
  /\ rights' = rights \ {<<a, right, v>>}
  /\ regrant' = regrant - 1
  /\ UNCHANGED <<ev, ver, made, closed, frozen, forked, front, props, sent,
                 okWrites, okRefusal, okAdopt, okUndo>>

\* The person puts another view on their screen. It may be a closed one.
Show(v) ==
  /\ v \in made /\ v # front
  /\ front' = v
  /\ UNCHANGED <<ev, ver, made, closed, frozen, forked, props, sent, rights, regrant,
                 okWrites, okRefusal, okAdopt, okUndo>>

\* The work in an alternative ends, whoever is looking at it. Proposals to it that still wait will be
\* refused.
Close(a, x) ==
  /\ x \in made \ (closed \cup {Main})
  /\ May(a, "close", x)
  /\ closed' = closed \cup {x}
  /\ frozen' = [frozen EXCEPT ![x] = ver[x]]
  /\ UNCHANGED <<ev, ver, made, forked, front, props, sent, rights, regrant,
                 okWrites, okRefusal, okAdopt, okUndo>>

\* The registers that the events of alternative x were worked out from, as the events record it.
ReadBy(x) == UNION {ev[e].reads : e \in ver[x] \ forked[x]}

\* Alternative x is taken into view t, and the work in x ends. The actor needs the right to write in t
\* and the right to close x. Only the person may do it without care.
Adopt(a, x, t, careful) ==
  /\ x \in made \ {Main} /\ t \in made \ {x} /\ Room
  /\ Closing = "final" => t \notin closed
  /\ Grants # "ignored" => May(a, "write", t) /\ May(a, "close", x)
  /\ careful \/ a = Person \/ Insist = "anyone"
  /\ LET F == forked[x]
         start == Scene(F)
         theirs == Scene(ver[x])
         ours == Scene(ver[t])
         touched == {r \in Regs : theirs[r] # start[r]}
         W == {r \in touched : ours[r] # theirs[r]}
         depends == IF Adoption = "writes" THEN touched ELSE touched \cup ReadBy(x)
         extra == IF Adoption = "union" THEN ver[x] ELSE {}
         S == ver[t] \cup extra \cup {NewId}
     IN /\ W # {}
        /\ careful => \A r \in depends : ours[r] \in {start[r], theirs[r]}
        /\ Land(a, "adopt", t, t, extra, W, [r \in W |-> theirs[r]],
                IF Adoption = "forgets" THEN {} ELSE ReadBy(x), F,
                May(a, "write", t) /\ May(a, "close", x),
                [careful |-> careful, took |-> ver[x] \ F, start |-> start, theirs |-> theirs, ours |-> ours])
        \* Afterwards the target has the alternative's values where it changed, and its own elsewhere.
        /\ \E T \in {S} : okAdopt' = (okAdopt /\ \A r \in Regs :
                                        Val(T, r)' = IF r \in touched THEN theirs[r] ELSE ours[r])
        \* Hiding the one adoption event gives back the scene from before it.
        /\ \E T \in {S \ {NewId}} : okUndo' = (okUndo /\ \A r \in Regs : Val(T, r)' = ours[r])
  /\ closed' = closed \cup {x}
  /\ frozen' = [frozen EXCEPT ![x] = IF x \in closed THEN @ ELSE ver[x]]
  /\ UNCHANGED <<made, forked, front, props, sent, rights, regrant, okWrites, okRefusal>>

Init ==
  /\ ev = <<>>
  /\ ver = [v \in Views |-> {}]
  /\ made = {Main}
  /\ closed = {}
  /\ frozen = [v \in Views |-> {}]
  /\ forked = [v \in Views |-> {}]
  /\ front = Main
  /\ props = {}
  /\ sent = 0
  /\ rights = Preset
  /\ regrant = MaxGrants
  /\ okWrites = TRUE /\ okRefusal = TRUE /\ okAdopt = TRUE /\ okUndo = TRUE

Next ==
  \/ \E a \in Agents, v \in Views, R \in SUBSET Regs, W \in SUBSET Regs : Propose(a, v, R, W)
  \/ \E p \in props : Decide(p)
  \/ \E W \in SUBSET Regs : Edit(W)
  \/ \E a \in Actors, v \in Views, x \in Views : Fork(a, v, x)
  \/ \E a \in Agents, right \in Granted, v \in Views : Grant(a, right, v) \/ Revoke(a, right, v)
  \/ \E v \in Views : Show(v)
  \/ \E a \in Actors, x \in Views : Close(a, x)
  \/ \E a \in Actors, x \in Views, t \in Views, careful \in BOOLEAN : Adopt(a, x, t, careful)

Spec == Init /\ [][Next]_vars
\* A bound for the larger runs: the person stays on the main view. Agents still work in every view.
PersonStays == front = Main
\* The device answers every proposal. Nothing is assumed about people or agents.
FairSpec == Spec /\ WF_vars(\E p \in props : Decide(p))

(***************************************************************************)
(* Properties                                                              *)
(***************************************************************************)
TypeOK ==
  /\ Len(ev) <= MaxEvents /\ sent <= MaxProposals /\ Cardinality(props) <= sent
  /\ Main \in made /\ made \subseteq Views /\ front \in made
  /\ closed \subseteq made \ {Main}
  /\ rights \subseteq Agents \X Granted \X Views /\ regrant \in 0..MaxGrants
  /\ \A v \in Views : ver[v] \subseteq Ids /\ forked[v] \subseteq ver[v]
  /\ \A p \in props : p.view \in made /\ p.base \subseteq ver[p.view]

\* No lost update: when a proposal or an edit landed, every register it had read still held the value it
\* read. (What an adoption keeps as its reads is covered by CarefulIsFresh.)
NoStaleRead ==
  \A e \in Ids : ev[e].right = "write" => \A r \in ev[e].reads : Val(ev[e].base, r) = Val(ev[e].on, r)

\* A change lands in the view its author named, whatever is on the screen.
LandsWhereAsked == \A e \in Ids : ev[e].in = ev[e].asked

\* Every change was allowed by the table of rights at the moment it landed, whatever the table said
\* before or says now.
OnlyPermitted == \A e \in Ids : ev[e].allowed

\* Nothing lands in a view after it was closed.
ClosedIsFinal == \A v \in closed : ver[v] = frozen[v]

NoFalseRefusal == okRefusal

\* A view holds what it started from and what landed in it, and nothing else.
Isolated == \A v \in made : ver[v] = forked[v] \cup {e \in Ids : ev[e].in = v}

ReadYourWrites == okWrites
AdoptIsExact == okAdopt
OneUndoRevertsAdoption == okUndo

\* What the events E were really worked out from: what each proposal or edit read and, for an adoption,
\* what the events of the alternative it took were worked out from, whatever the adoption's own event
\* kept. Only the properties use it.
RECURSIVE Basis(_)
Basis(E) ==
  UNION {IF ev[e].right = "adopt" THEN Basis(ev[e].note.took) ELSE ev[e].reads : e \in E}

\* What care promises about adoption `a`: for every register the alternative changed or was worked out
\* from, the target still held the value the alternative started from or the alternative's own.
Fresh(a) ==
  \A r \in Regs :
    (\/ ev[a].note.theirs[r] # ev[a].note.start[r]
     \/ r \in Basis(ev[a].note.took))
      => ev[a].note.ours[r] \in {ev[a].note.start[r], ev[a].note.theirs[r]}

\* An adoption with care landed only when the target was fresh in that sense.
CarefulIsFresh == \A a \in Ids : ev[a].note.careful => Fresh(a)

\* An alternative taken in by an agent landed only when the target was fresh, with or without the word
\* "care": an agent never replaces a value that moved away from what the alternative started from. Only
\* the person can decide that.
AgentsTakeInWithCare == \A a \in Ids : (ev[a].right = "adopt" /\ ev[a].by # Person) => Fresh(a)

\* Every proposal gets its answer.
Decided == <>[](props = {})
=============================================================================
