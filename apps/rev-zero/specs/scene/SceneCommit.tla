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
(* An agent never writes to the scene. It looks at a view, at some moment, *)
(* and later PROPOSES registers to write, naming that view and what its    *)
(* change was worked out from (`reads`): registers, each with the value it *)
(* had when the agent looked. A write reads what it overwrites, so the     *)
(* registers written are always among them, with the value their author    *)
(* saw. Some time later the device DECIDES the proposal in one step: it    *)
(* lands as one event on top of the view, or it is refused. It is refused  *)
(* when its author may not write there, when the view was closed, or when  *)
(* a register it read has another value now. The answer carries the new    *)
(* version, so the author sees its own change. A proposal also names a     *)
(* version as its `base`. The device decides nothing by it.                *)
(*                                                                         *)
(* An agent may also ask to GO BACK to an earlier version of the view it   *)
(* works in. That is one change with the old values, and it is refused     *)
(* when anything landed in the view after the version the agent names as   *)
(* seen (`base`), because going back replaces everything. Here an agent    *)
(* names the version of the moment it asks: its runtime names a version of *)
(* which it has shown the agent everything.                                *)
(*                                                                         *)
(* The person's own edit lands at once. While their hand is still on       *)
(* something, the edit is a DRAFT: registers that show, on their screen, a *)
(* value that is not an event yet. Until the draft is recorded, whatever   *)
(* an agent asks that reads or writes one of those registers in that view  *)
(* is refused, a going back in that view is refused, and the view is not   *)
(* closed. So the draft lands on the values the person saw when their hand *)
(* came down. Anything else the person does records the draft first. A     *)
(* hand that lifts where it came down DROPS the draft: nothing is recorded.*)
(*                                                                         *)
(* What an agent may do is a TABLE OF RIGHTS that the device keeps: rows of*)
(* an agent, a right (fork, write or close) and a view. Everyone may look. *)
(* The person may do everything. The table is set by whoever starts an     *)
(* agent and can change at any time. Whoever started an agent can also END *)
(* it: every right it has goes in one step, whatever it still has waiting, *)
(* and it is given none again. The one thing an agent's own call adds is   *)
(* its rights over an alternative it starts. The device reads the table at *)
(* the moment it decides, and at the moment an alternative is started or a *)
(* view is closed. Three presets are the roles of the design: a VIEWER has *)
(* no right, a BUILDER may fork anywhere and gets the rights to write in   *)
(* and to close each alternative it starts, and an ADMIN has every right.  *)
(* A right "on every view" is a row for each view, those that do not exist *)
(* yet included, and taking it away for one view removes that one row. An  *)
(* admin's changes are still proposals that the device decides.            *)
(*                                                                         *)
(* TAKING an alternative IN (adopting it) writes, as one event on the      *)
(* TARGET, the registers the alternative changed since it was forked, where*)
(* the target does not hold the same value already. The target is the      *)
(* nearest view that is still open, from the view the alternative was      *)
(* started in upward: the main view or another alternative. Nothing else of*)
(* the alternative enters the target, so one Undo takes it back. The device*)
(* works out what to write at the moment it adopts, so nothing can change  *)
(* in between. When the target holds all of it already, no event is made.  *)
(* Either way the work in the alternative ends, so taking in needs the     *)
(* right to write in the target and the right to close the alternative.    *)
(* With CARE it is refused when the target now holds, for a register the   *)
(* alternative changed or was worked out from, a value that is neither the *)
(* one the alternative started from nor the alternative's own. Without     *)
(* care the alternative's values win, and only the person may ask for      *)
(* that. The one event keeps, as its reads, what the alternative was       *)
(* worked out from, so that care still asks for it when the target is      *)
(* itself taken in later.                                                  *)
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
(*            "base":     for a register it writes, compare with the value *)
(*                        of the base the proposal names, not with what    *)
(*                        its author saw                                   *)
(*   Target   "named":    land in the view the proposal names              *)
(*            "front":    land in the view on the person's screen          *)
(*   Stale    "refuse":   answer a stale proposal at once                  *)
(*            "hold":     keep it until the view matches again             *)
(*   Grants   "checked":  the device reads the table of rights when it     *)
(*                        decides                                          *)
(*            "proposed": it uses what the table said when the proposal    *)
(*                        was made                                         *)
(*            "ignored":  it lands whatever is proposed                    *)
(*            "fork":     anyone starts an alternative                     *)
(*            "close":    anyone closes a view                             *)
(*            "regrant":  an agent that was ended is given rights again    *)
(*   Adoption "squash":   one event with the alternative's values          *)
(*            "union":    that event and every event of the alternative    *)
(*            "writes":   one event, and care looks only at the registers  *)
(*                        the alternative changed, not at what it read     *)
(*            "reads only": one event, and care looks only at what the     *)
(*                        alternative read and did not change              *)
(*            "forgets":  one event that does not keep what the            *)
(*                        alternative read, so care misses it when the     *)
(*                        target is itself taken in later                  *)
(*            "open":     the alternative's work goes on when nothing      *)
(*                        needed writing                                   *)
(*            "anywhere": an alternative is taken into any view            *)
(*   Closing  "final":    a proposal to a closed view is refused           *)
(*            "ignored":  it lands                                         *)
(*   Insist   "person":   only the person takes an alternative in without  *)
(*                        care                                             *)
(*            "anyone":   an agent may too                                 *)
(*   Back     "checked":  going back is refused when the view moved        *)
(*            "unseen":   it lands whatever landed meanwhile               *)
(*            "forgets":  its event keeps nothing of what the values it    *)
(*                        brought back were worked out from                *)
(*   Drafts   "held":     what an agent asks that touches a drafted        *)
(*                        register is refused                              *)
(*            "ignored":  it lands under the person's hand                 *)
(* One more constant is no mistake but a smaller way to the same runs.     *)
(*   Screen   "one":      the person turns the screen to a view and edits  *)
(*                        that one                                         *)
(*            "any":      an edit goes to any view that exists, and which  *)
(*                        one is on the screen is left out. Turning the    *)
(*                        screen is always possible and only decides where *)
(*                        an edit or a draft goes, so without drafts every *)
(*                        run of "one" is a run of "any" with the turns    *)
(*                        taken out, and the other way round               *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS Person, Admins, Builders, Viewers, Regs, Views, Main,
          MaxEvents, MaxProposals, MaxGrants, MaxBacks, MaxDrafts,
          Check, Target, Stale, Grants, Adoption, Closing, Insist, Back, Drafts, Screen

ASSUME Screen = "any" => MaxDrafts = 0 /\ Target = "named"

VARIABLES ev,      \* every event ever landed, by id
          ver,     \* the version of each view: a set of events
          made,    \* the views that exist
          closed,  \* the views whose work has ended
          frozen,  \* the version a view had when it was closed
          forked,  \* the version a view started from
          origin,  \* the view a view was started in
          front,   \* the view on the person's screen
          props,   \* the proposals that wait for their answer
          sent,    \* how many proposals were ever made
          rights,  \* the table of rights: agent, right, view
          regrant, \* how many times the table may still be changed from outside
          over,    \* the agents that were ended
          draft,   \* what the person's hand is on: a view, registers and the version they saw
          left,    \* how many times an agent may still ask to go back, and the person start a draft
          \* The rest only records what happened, so that the properties can speak of it.
          taken,   \* the views that were taken in
          okWrites, okRefusal, okAdopt, okUndo, okBack, okViews

vars == <<ev, ver, made, closed, frozen, forked, origin, front, props, sent, rights, regrant, over, draft, left,
          taken, okWrites, okRefusal, okAdopt, okUndo, okBack, okViews>>

Agents == Admins \cup Builders \cup Viewers
Actors == {Person} \cup Agents
Granted == {"fork", "write", "close"}
Ids == 1..Len(ev)
NewId == Len(ev) + 1
Max(S) == IF S = {} THEN 0 ELSE CHOOSE x \in S : \A y \in S : y <= x
Alike == Permutations(Regs) \cup Permutations(Views \ {Main}) \cup Permutations(Builders)
           \cup Permutations(Admins)
NoDraft == [view |-> Main, regs |-> {}, base |-> {}]
Drafting == draft.regs # {}
\* Room for one more event, counting one for each proposal that still waits for its answer and one for
\* a draft that is not recorded yet.
Room == Len(ev) + Cardinality(props) + (IF Drafting THEN 1 ELSE 0) < MaxEvents

\* The scene as a function of a set of events, as in SceneHistory without marks.
Before(a, b) == \/ ev[a].depth < ev[b].depth
                \/ ev[a].depth = ev[b].depth /\ a < b
Top(X) == CHOOSE m \in X : \A x \in X : x = m \/ Before(x, m)
Cands(S, r) == {c \in S : r \in ev[c].regs}
Val(S, r) == IF Cands(S, r) = {} THEN 0 ELSE ev[Top(Cands(S, r))].val[r]
Scene(S) == [r \in Regs |-> Val(S, r)]
Heads(S) == {i \in S : \A j \in S : i \notin ev[j].par}
Closed(S) == \A i \in S : ev[i].par \subseteq S
\* The person's hand is on one of the registers K of view v.
Held(v, K) == Drafts = "held" /\ Drafting /\ draft.view = v /\ K \cap draft.regs # {}
Nothing == [r \in {} |-> 0]

\* What an actor may do in a view now: look, fork, write or close. Taking an alternative in is a write
\* in the target and the closing of the alternative.
May(a, right, v) ==
  \/ a = Person
  \/ right = "look"
  \/ <<a, right, v>> \in rights

\* The three roles of the design, as the table a device starts with.
Preset == {<<a, r, v>> : a \in Admins, r \in Granted, v \in Views}
            \cup {<<a, "fork", v>> : a \in Builders, v \in Views}

\* One event lands on top of view v. `R` is the registers it keeps as read, `saw` the values a proposal
\* or an edit read them at, `ok` whether the table of rights allowed it at this moment, and `note` only
\* records what the properties speak of.
Land(a, right, asked, v, extra, W, vals, R, saw, base, ok, note) ==
  LET cur == ver[v]
      par == Heads(cur) \cup Heads(extra)
  IN /\ ev' = Append(ev, [by |-> a, right |-> right, asked |-> asked, in |-> v, par |-> par,
                          depth |-> 1 + Max({ev[p].depth : p \in par}),
                          regs |-> W, val |-> vals, reads |-> R, saw |-> saw, base |-> base, on |-> cur,
                          plus |-> extra, allowed |-> ok, late |-> a \in over, note |-> note])
     /\ ver' = [ver EXCEPT ![v] = cur \cup extra \cup {NewId}]
Plain == [careful |-> FALSE]

\* The author of a landed change sees it: the registers it wrote hold its values.
WritesShow(v, extra, W, vals) ==
  \E S \in {ver[v] \cup extra \cup {NewId}} :
    okWrites' = (okWrites /\ \A r \in W : Val(S, r)' = vals[r])

\* An agent looked at view v when the view was at L, and proposes now a change that it worked out from
\* the registers R as they were then. It reads what it overwrites as well, so it says what it saw of every
\* register it writes. It names the version of this moment as its base, which decides nothing. `seen` only
\* records what its author really saw, for the properties.
Propose(a, v, L, R, W) ==
  /\ a \in Agents /\ v \in made /\ W # {}
  /\ L \subseteq ver[v] /\ Closed(L)
  /\ sent < MaxProposals /\ Room
  /\ LET p == [kind |-> "write", by |-> a, view |-> v, base |-> ver[v],
               reads |-> [r \in R \cup W |-> IF Check = "base" /\ r \in W THEN Val(ver[v], r) ELSE Val(L, r)],
               seen |-> [r \in R \cup W |-> Val(L, r)], writes |-> W, to |-> {},
               may |-> May(a, "write", v)]
     IN /\ p \notin props
        /\ props' = props \cup {p}
  /\ sent' = sent + 1
  /\ UNCHANGED <<ev, ver, made, closed, frozen, forked, origin, front, rights, regrant, over, draft, left,
                 taken, okWrites, okRefusal, okAdopt, okUndo, okBack, okViews>>

\* An agent that has seen all of view v as it is now asks to go back to V, an earlier version of that view.
ProposeBack(a, v, V) ==
  /\ a \in Agents /\ v \in made /\ left.backs > 0
  /\ V \subseteq ver[v] /\ V # ver[v] /\ Closed(V)
  /\ sent < MaxProposals /\ Room
  /\ LET p == [kind |-> "back", by |-> a, view |-> v, base |-> ver[v], reads |-> Nothing, seen |-> Nothing,
               writes |-> {}, to |-> V, may |-> May(a, "write", v)]
     IN /\ p \notin props
        /\ props' = props \cup {p}
  /\ sent' = sent + 1
  /\ left' = [left EXCEPT !.backs = @ - 1]
  /\ UNCHANGED <<ev, ver, made, closed, frozen, forked, origin, front, rights, regrant, over, draft,
                 taken, okWrites, okRefusal, okAdopt, okUndo, okBack, okViews>>

Changed(p, cur) == \E r \in DOMAIN p.reads : Val(cur, r) # p.reads[r]
IsStale(p, cur) ==
  CASE Check \in {"reads", "base"} -> Changed(p, cur)
    [] Check = "version" -> cur # p.base
    [] OTHER -> FALSE

\* What going back to V keeps as read: what the changes that gave V's values were worked out from.
BackReads(V, W) ==
  IF Back = "forgets" THEN {}
  ELSE UNION {ev[Top(Cands(V, r))].reads : r \in {x \in W : Cands(V, x) # {}}}

Decide(p) ==
  /\ p \in props
  /\ LET v == IF Target = "named" THEN p.view ELSE front
         cur == ver[v]
         allowed == CASE Grants = "proposed" -> p.may
                      [] Grants = "ignored" -> TRUE
                      [] OTHER -> May(p.by, "write", p.view)
         then == Scene(p.to)
         B == {r \in Regs : Val(cur, r) # then[r]}
     IN IF \/ ~allowed
           \/ Closing = "final" /\ p.view \in closed
        THEN UNCHANGED <<ev, ver, okWrites, okRefusal, okBack>>
        ELSE IF p.kind = "back"
        THEN IF \/ Back # "unseen" /\ cur # p.base
                \/ Drafts = "held" /\ Drafting /\ draft.view = v
                \/ B = {}
             \* Refused because the view moved or the person's hand is in it, or nothing to write.
             THEN UNCHANGED <<ev, ver, okWrites, okRefusal, okBack>>
             ELSE /\ Land(p.by, "back", p.view, v, {}, B, [r \in B |-> then[r]], BackReads(p.to, B), Nothing,
                          p.base, May(p.by, "write", v), Plain)
                  \* Afterwards the view reads as the version asked for.
                  /\ \E S \in {cur \cup {NewId}} : okBack' = (okBack /\ \A r \in Regs : Val(S, r)' = then[r])
                  /\ UNCHANGED <<okWrites, okRefusal>>
        ELSE IF Held(v, DOMAIN p.reads)
        THEN UNCHANGED <<ev, ver, okWrites, okRefusal, okBack>>
        ELSE IF IsStale(p, cur)
        THEN /\ Stale = "refuse"
             \* A proposal is refused as stale only when a register it read really changed.
             /\ okRefusal' = (okRefusal /\ Changed(p, cur))
             /\ UNCHANGED <<ev, ver, okWrites, okBack>>
        ELSE /\ Land(p.by, "write", p.view, v, {}, p.writes, [r \in p.writes |-> NewId], DOMAIN p.reads, p.seen,
                     p.base, May(p.by, "write", v), Plain)
             /\ WritesShow(v, {}, p.writes, [r \in p.writes |-> NewId])
             /\ UNCHANGED <<okRefusal, okBack>>
  /\ props' = props \ {p}
  /\ UNCHANGED <<made, closed, frozen, forked, origin, front, sent, rights, regrant, over, draft, left,
                 taken, okAdopt, okUndo, okViews>>

\* The person changes what is on their screen in one touch. It lands at once: they saw the newest
\* version. A closed view takes no edit either.
Edit(W, v) ==
  /\ v \in made /\ (Screen = "one" => v = front)
  /\ W # {} /\ Room /\ ~Drafting
  /\ Closing = "final" => v \notin closed
  /\ Land(Person, "write", v, v, {}, W, [r \in W |-> NewId], W, [r \in W |-> Val(ver[v], r)],
          ver[v], TRUE, Plain)
  /\ WritesShow(v, {}, W, [r \in W |-> NewId])
  /\ UNCHANGED <<made, closed, frozen, forked, origin, front, props, sent, rights, regrant, over, draft, left,
                 taken, okRefusal, okAdopt, okUndo, okBack, okViews>>

\* The person puts a hand on something: the registers W show a value that is not an event yet.
Begin(W) ==
  /\ W # {} /\ left.drafts > 0 /\ ~Drafting /\ Room
  /\ front \notin closed
  /\ draft' = [view |-> front, regs |-> W, base |-> ver[front]]
  /\ left' = [left EXCEPT !.drafts = @ - 1]
  /\ UNCHANGED <<ev, ver, made, closed, frozen, forked, origin, front, props, sent, rights, regrant, over,
                 taken, okWrites, okRefusal, okAdopt, okUndo, okBack, okViews>>

\* The hand lifts: the draft is recorded as one event that read what the person saw when it began.
\* Anything else the person does records the draft first, so nothing else of theirs happens before.
Record ==
  /\ Drafting
  /\ LET v == draft.view
         W == draft.regs
     IN /\ Land(Person, "write", v, v, {}, W, [r \in W |-> NewId], W, [r \in W |-> Val(draft.base, r)],
                draft.base, TRUE, Plain)
        /\ WritesShow(v, {}, W, [r \in W |-> NewId])
  /\ draft' = NoDraft
  /\ UNCHANGED <<made, closed, frozen, forked, origin, front, props, sent, rights, regrant, over, left,
                 taken, okRefusal, okAdopt, okUndo, okBack, okViews>>

\* The hand lifts where it came down: nothing changed, so nothing is recorded.
Drop ==
  /\ Drafting
  /\ draft' = NoDraft
  /\ UNCHANGED <<ev, ver, made, closed, frozen, forked, origin, front, props, sent, rights, regrant, over, left,
                 taken, okWrites, okRefusal, okAdopt, okUndo, okBack, okViews>>

\* An alternative starts in a view, as a copy of that view's version. Nothing is copied: it is a second
\* name. An agent that starts one may write in it and close it. The table is read at this moment.
Fork(a, v, x) ==
  /\ v \in made /\ x \in Views \ made
  /\ Grants = "fork" \/ May(a, "fork", v)
  /\ a = Person => ~Drafting
  /\ made' = made \cup {x}
  /\ ver' = [ver EXCEPT ![x] = ver[v]]
  /\ forked' = [forked EXCEPT ![x] = ver[v]]
  /\ origin' = [origin EXCEPT ![x] = v]
  /\ rights' = IF a \in Agents THEN rights \cup {<<a, "write", x>>, <<a, "close", x>>} ELSE rights
  /\ okViews' = (okViews /\ May(a, "fork", v))
  /\ UNCHANGED <<ev, closed, frozen, front, props, sent, regrant, over, draft, left,
                 taken, okWrites, okRefusal, okAdopt, okUndo, okBack>>

\* Whoever started an agent gives it a right or takes one away: a worker gets the right to write in the
\* alternative of the thread that started it. Never the agent itself, and never an agent that was ended.
Grant(a, right, v) ==
  /\ regrant > 0 /\ a \in Agents /\ right \in Granted /\ v \in made
  /\ Grants = "regrant" \/ a \notin over
  /\ <<a, right, v>> \notin rights
  /\ rights' = rights \cup {<<a, right, v>>}
  /\ regrant' = regrant - 1
  /\ UNCHANGED <<ev, ver, made, closed, frozen, forked, origin, front, props, sent, over, draft, left,
                 taken, okWrites, okRefusal, okAdopt, okUndo, okBack, okViews>>

Revoke(a, right, v) ==
  /\ regrant > 0 /\ <<a, right, v>> \in rights
  /\ rights' = rights \ {<<a, right, v>>}
  /\ regrant' = regrant - 1
  /\ UNCHANGED <<ev, ver, made, closed, frozen, forked, origin, front, props, sent, over, draft, left,
                 taken, okWrites, okRefusal, okAdopt, okUndo, okBack, okViews>>

\* Whoever started an agent ends it: every right it has goes in this one step. What it still has
\* waiting is answered later, by the table as it is then.
End(a) ==
  /\ regrant > 0 /\ a \in Agents \ over
  /\ rights' = {t \in rights : t[1] # a}
  /\ over' = over \cup {a}
  /\ regrant' = regrant - 1
  /\ UNCHANGED <<ev, ver, made, closed, frozen, forked, origin, front, props, sent, draft, left,
                 taken, okWrites, okRefusal, okAdopt, okUndo, okBack, okViews>>

\* The person puts another view on their screen. It may be a closed one.
Show(v) ==
  /\ Screen = "one" /\ v \in made /\ v # front /\ ~Drafting
  /\ front' = v
  /\ UNCHANGED <<ev, ver, made, closed, frozen, forked, origin, props, sent, rights, regrant, over, draft, left,
                 taken, okWrites, okRefusal, okAdopt, okUndo, okBack, okViews>>

\* The work in an alternative ends, whoever is looking at it. Proposals to it that still wait will be
\* refused. A draft in it is recorded first. The table is read at this moment.
Close(a, x) ==
  /\ x \in made \ (closed \cup {Main})
  /\ Grants = "close" \/ May(a, "close", x)
  /\ ~(Drafting /\ (a = Person \/ (Drafts = "held" /\ draft.view = x)))
  /\ closed' = closed \cup {x}
  /\ frozen' = [frozen EXCEPT ![x] = ver[x]]
  /\ okViews' = (okViews /\ May(a, "close", x))
  /\ UNCHANGED <<ev, ver, made, forked, origin, front, props, sent, rights, regrant, over, draft, left,
                 taken, okWrites, okRefusal, okAdopt, okUndo, okBack>>

\* The registers that the events of alternative x were worked out from, as the events record it.
ReadBy(x) == UNION {ev[e].reads : e \in ver[x] \ forked[x]}

\* The nearest view up the line of v whose work has not ended, v itself first. The main view's never ends.
RECURSIVE StillOpen(_)
StillOpen(v) == IF v \in closed THEN StillOpen(origin[v]) ELSE v

\* Alternative x is taken into view t, the nearest view up its line that is still open: the view it was
\* started in, or, when the work there has ended, the one that view was started in. The work in x ends. The actor
\* needs the right to write in t and the right to close x. Only the person may do it without care. When
\* the target already holds all of it, nothing is written and the work in x ends all the same. When the
\* view on the person's screen is taken in, by anyone, the screen turns to the target.
Adopt(a, x, t, careful) ==
  /\ x \in made \ {Main} /\ t \in made \ {x} /\ Room
  /\ Adoption = "anywhere" \/ t = StillOpen(origin[x])
  /\ Closing = "final" => t \notin closed
  /\ Grants # "ignored" => May(a, "write", t) /\ May(a, "close", x)
  /\ careful \/ a = Person \/ Insist = "anyone"
  /\ ~(Drafting /\ (a = Person \/ (Drafts = "held" /\ draft.view = x)))
  /\ LET F == forked[x]
         start == Scene(F)
         theirs == Scene(ver[x])
         ours == Scene(ver[t])
         touched == {r \in Regs : theirs[r] # start[r]}
         W == {r \in touched : ours[r] # theirs[r]}
         depends == IF Adoption = "writes" THEN touched ELSE touched \cup ReadBy(x)
         extra == IF Adoption = "union" THEN ver[x] ELSE {}
         S == ver[t] \cup extra \cup {NewId}
         asked == IF Adoption = "reads only" THEN depends \ touched ELSE depends
     IN /\ careful => \A r \in asked : ours[r] \in {start[r], theirs[r]}
        /\ ~Held(t, touched \cup depends)
        /\ IF W = {}
           THEN UNCHANGED <<ev, ver, okAdopt, okUndo>>
           ELSE /\ Land(a, "adopt", t, t, extra, W, [r \in W |-> theirs[r]],
                        IF Adoption = "forgets" THEN {} ELSE ReadBy(x), Nothing, F,
                        May(a, "write", t) /\ May(a, "close", x),
                        [careful |-> careful, took |-> ver[x] \ F, theirs |-> theirs, from |-> x])
                \* Afterwards the target has the alternative's values where it changed, and its own
                \* elsewhere.
                /\ \E T \in {S} : okAdopt' = (okAdopt /\ \A r \in Regs :
                                                Val(T, r)' = IF r \in touched THEN theirs[r] ELSE ours[r])
                \* Hiding the one adoption event gives back the scene from before it.
                /\ \E T \in {S \ {NewId}} : okUndo' = (okUndo /\ \A r \in Regs : Val(T, r)' = ours[r])
        /\ closed' = IF Adoption = "open" /\ W = {} THEN closed ELSE closed \cup {x}
  /\ frozen' = [frozen EXCEPT ![x] = IF x \in closed THEN @ ELSE ver[x]]
  /\ taken' = taken \cup {x}
  /\ front' = IF front = x THEN t ELSE front
  /\ okViews' = (okViews /\ May(a, "write", t) /\ May(a, "close", x))
  /\ UNCHANGED <<made, forked, origin, props, sent, rights, regrant, over, draft, left,
                 okWrites, okRefusal, okBack>>

Init ==
  /\ ev = <<>>
  /\ ver = [v \in Views |-> {}]
  /\ made = {Main}
  /\ closed = {}
  /\ frozen = [v \in Views |-> {}]
  /\ forked = [v \in Views |-> {}]
  /\ origin = [v \in Views |-> Main]
  /\ front = Main
  /\ props = {}
  /\ sent = 0
  /\ rights = Preset
  /\ regrant = MaxGrants
  /\ over = {}
  /\ draft = NoDraft
  /\ left = [backs |-> MaxBacks, drafts |-> MaxDrafts]
  /\ taken = {}
  /\ okWrites = TRUE /\ okRefusal = TRUE /\ okAdopt = TRUE /\ okUndo = TRUE /\ okBack = TRUE /\ okViews = TRUE

Next ==
  \* The first line asks again what `Propose` and `ProposeBack` ask themselves, so that the earlier
  \* versions of a view are listed only where a proposal can still be made.
  \/ /\ sent < MaxProposals /\ Room
     /\ \/ \E a \in Agents, v \in made, W \in SUBSET Regs \ {{}} : \E R \in SUBSET (Regs \ W) :
             \E L \in SUBSET ver[v] : Propose(a, v, L, R, W)
        \/ left.backs > 0 /\ \E a \in Agents, v \in made : \E V \in SUBSET ver[v] : ProposeBack(a, v, V)
  \/ \E p \in props : Decide(p)
  \/ \E W \in SUBSET Regs : Begin(W) \/ \E v \in Views : Edit(W, v)
  \/ Record \/ Drop
  \/ \E a \in Actors, v \in Views, x \in Views : Fork(a, v, x)
  \/ \E a \in Agents, right \in Granted, v \in Views : Grant(a, right, v) \/ Revoke(a, right, v)
  \/ \E a \in Agents : End(a)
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
  /\ rights \subseteq Agents \X Granted \X Views /\ regrant \in 0..MaxGrants /\ over \subseteq Agents
  /\ draft.view \in made /\ draft.regs \subseteq Regs /\ draft.base \subseteq ver[draft.view]
  /\ left.backs \in 0..MaxBacks /\ left.drafts \in 0..MaxDrafts
  /\ \A v \in Views : ver[v] \subseteq Ids /\ forked[v] \subseteq ver[v] /\ origin[v] \in made
  /\ taken \subseteq made \ {Main}
  /\ \A p \in props : p.view \in made /\ p.base \subseteq ver[p.view] /\ p.to \subseteq p.base

\* No lost update: when a proposal, an edit or a draft landed, every register it had read still held
\* the value its author saw there, whenever that was, the registers it wrote included. (What an adoption
\* keeps as its reads is covered by CarefulIsFresh.)
NoStaleRead ==
  \A e \in Ids : ev[e].right = "write" => \A r \in DOMAIN ev[e].saw : ev[e].saw[r] = Val(ev[e].on, r)

\* A going back never takes away a change its author had not seen: nothing had landed in the view
\* after the version the agent named as seen.
BackSawEverything == \A e \in Ids : ev[e].right = "back" => ev[e].on \subseteq ev[e].base
\* And the view then reads as the version it asked for.
BackIsExact == okBack

\* An agent that was ended lands nothing afterwards, whatever it still had waiting.
EndedLandsNothing == \A e \in Ids : ~ev[e].late

\* A change lands in the view its author named, whatever is on the screen.
LandsWhereAsked == \A e \in Ids : ev[e].in = ev[e].asked

\* Every change was allowed by the table of rights at the moment it landed, whatever the table said
\* before or says now. So was every start of an alternative, every closing and every taking in, also one
\* that wrote nothing.
OnlyPermitted == okViews /\ \A e \in Ids : ev[e].allowed

\* Nothing lands in a view after it was closed.
ClosedIsFinal == \A v \in closed : ver[v] = frozen[v]

\* A view that was taken in is closed, also when nothing needed writing. With ClosedIsFinal, nothing lands
\* in it afterwards.
TakenInIsClosed == taken \subseteq closed

\* An alternative is taken up its own line, and past no view that is still open: every view between the
\* alternative and the view that took it in has ended. The target holds none of the alternative's own
\* events. Care compares values with those at the alternative's start, so it needs no more than that.
RECURSIVE UpTo(_, _)
UpTo(v, t) == \/ v = t
              \/ v # Main /\ v \in closed /\ UpTo(origin[v], t)
TakenUpTheLine ==
  \A a \in Ids : ev[a].right = "adopt" =>
    /\ UpTo(origin[ev[a].note.from], ev[a].in)
    /\ ev[a].note.took \cap ev[a].on = {}

NoFalseRefusal == okRefusal

\* A view holds what it started from and what landed in it, and nothing else.
Isolated == \A v \in made : ver[v] = forked[v] \cup {e \in Ids : ev[e].in = v}

ReadYourWrites == okWrites
AdoptIsExact == okAdopt
OneUndoRevertsAdoption == okUndo

\* The proposals, edits and drafts whose work the events E carry, through any alternative taken in on
\* the way and through any going back, whatever those events kept. A going back carries the changes
\* whose values it brought back: a value here names the event that first wrote it. Only the properties
\* use it.
RECURSIVE Origins(_)
Origins(E) ==
  UNION {IF ev[e].right = "adopt" THEN Origins(ev[e].note.took)
         ELSE IF ev[e].right = "write" THEN {e}
         ELSE {ev[e].val[r] : r \in ev[e].regs} \ {0} : e \in E}

\* What care promises about adoption `a`, said of what was really read: afterwards, every register that
\* a change it carried in was worked out from holds, in the target, the value that change read, or a
\* value one of those changes wrote, or the value the alternative itself held. So care never lets work
\* into a view that was worked out from a value the view does not have, unless the alternative did not
\* have it either (which only the person's taking in without care can bring about).
Sound(a) ==
  LET O == Origins(ev[a].note.took)
      after == ev[a].on \cup ev[a].plus \cup {a}
  IN \A e \in O : \A d \in DOMAIN ev[e].saw :
       LET now == Val(after, d)
       IN now = ev[e].saw[d] \/ now \in O \/ now = ev[a].note.theirs[d]

\* An adoption with care landed only when the target was sound in that sense.
CarefulIsFresh == \A a \in Ids : ev[a].note.careful => Sound(a)

\* An alternative taken in by an agent landed only when the target was sound, with or without the word
\* "care": an agent never brings in work that was worked out from a value the target has replaced. Only
\* the person can decide that.
AgentsTakeInWithCare == \A a \in Ids : (ev[a].right = "adopt" /\ ev[a].by # Person) => Sound(a)

\* What a careful taking in replaces was as the alternative found it when it was started. So nothing that was set in the
\* target since then is lost without the person's word.
CarefulKeepsNewer ==
  \A a \in Ids : (ev[a].right = "adopt" /\ (ev[a].note.careful \/ ev[a].by # Person)) =>
    \A r \in ev[a].regs : Val(ev[a].on, r) = Val(ev[a].base, r)

\* Every proposal gets its answer.
Decided == <>[](props = {})
=============================================================================
