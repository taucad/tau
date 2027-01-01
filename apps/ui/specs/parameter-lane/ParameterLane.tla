--------------------------- MODULE ParameterLane ---------------------------
(***************************************************************************)
(* The parameter lane of `cadMachine`: what a drag of one parameter shows  *)
(* while the kernel, the program of a table and the estimates between two  *)
(* kernel answers come and go (BRep field rendering, ruling PA-10 d). Only *)
(* the lane is modelled, not the rest of the machine: no connection,       *)
(* parking, heap recycling, entry change, field preview or capture itself. *)
(*                                                                         *)
(* Parties:                                                                *)
(*   person   drags a parameter, and commits or cancels the drag           *)
(*   pump     `useScrubDispatch`: sends the newest sample when no build    *)
(*            runs (`Scrub`), and says where the pointer is meanwhile      *)
(*            (`EstimateAhead`). Its waits may run out at any time, so the *)
(*            model lets it send whenever the unit is idle: every real     *)
(*            wait is one of the orders checked here                       *)
(*   kernel   answers its last request, or fails it. A request replaces    *)
(*            the one before it, of which the document says nothing more   *)
(*   program  the second request for the build in hand; it may come at any *)
(*            time, late, or say that the build has none                   *)
(*   panes    each gets the tables in its own time. It may skip some, and  *)
(*            never goes back to an earlier build                          *)
(*                                                                         *)
(* A parameter is `first` (`first-order`: only the kernel follows it, so   *)
(* it may be estimated) or `exact` (its program draws it inside `Guard`).  *)
(* Whether two answers may be combined, and how, is proved in              *)
(* `specs/lean/Estimate.lean`; `Estimable` below is that rule on small     *)
(* numbers. The model is untimed.                                          *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS
  Panes,         \* the panes that present the unit, all on a table view
  Params,        \* a subset of {"first", "exact"}
  Values,        \* what a parameter can be; the record begins at Base
  Base,
  Guard,         \* the values an `exact` parameter's program can draw
  Breaks,        \* the values of `first` whose table has another structure
  Flag,          \* `parameterAnchors`
  Warm,          \* the program of the first table is on screen at the start
  Kept,          \* how many answers of a drag are kept (8 in the code)
  VainLimit,     \* waits in vain before a drag is the kernel's (3 in the code)
  SameBytes,     \* a build at values that were built before brings the same bytes
  MaxDrags, MaxMoves, MaxBuilds, MaxFails, MaxRefusals, MaxNoProgram, MaxUnchecked, MaxLeaves,
  ProgramComes,  \* the second request is answered at all
  AskAnyTime,    \* a program also comes that no sample waits for: more than the code asks for
  Endless,       \* liveness: a drag moves on for as long as it is not settled
  Fault,         \* "none", or the rule that is taken out (see README.md)
  Labelled       \* whether `act` names the step, for the export

VARIABLES
  act,        \* the step that led here
  rec,        \* the parameter record
  rend,       \* `parameterRender`: what the last request was, and its sample
  run,        \* the kernel's request in hand
  evals,      \* every build so far; a build is its place in this list
  ev,         \* `evaluation`
  sup,        \* `supersededEvaluationId`, 0 for none
  st,         \* "idle", "loading" or "error"
  preview,    \* `preview`: none, a program's step or an estimate
  shown,      \* the table each pane has on screen
  prog,       \* `parameterLane.program`
  ans,        \* the last answer to the second request
  known,      \* the levels of the parameters are known
  step,       \* `parameterLane.step`: "none", "program" or "kernel"
  vain,       \* `parameterLane.vainWaits`
  checks,     \* builds whose comparison with the program is owed
  unchecked,  \* builds whose own program is not used
  anchors,    \* `parameterLane.anchors`
  drag,       \* the person's drag, and the pump's sample in hand
  used        \* what is left of the bounds

vars == <<act, rec, rend, run, evals, ev, sup, st, preview, shown, prog, ans, known, step, vain, checks, unchecked,
          anchors, drag, used>>

Label(a) == IF Labelled THEN a ELSE <<"-">>

---------------------------------------------------------------------------
(* Values and samples *)

BaseRecord == [q \in Params |-> Base]
NoSample == [par |-> "none", v |-> Base, rec |-> BaseRecord]
\* The values of a sample: the record with the dragged parameter over it.
Full(s) == IF s.par \in Params THEN [s.rec EXCEPT ![s.par] = s.v] ELSE s.rec

NoContent == [b |-> 0, t |-> FALSE]
NoProgram == [b |-> 0, c |-> NoContent]
\* A pane that has left its table shows no content, and `b` stays the last build it had.
HasTable(sh, p) == sh[p].c # NoContent
NoPreview == [k |-> "none", c |-> NoContent, value |-> BaseRecord, released |-> FALSE, free |-> FALSE, asked |-> 0]
NoRun == [on |-> FALSE, value |-> BaseRecord, tr |-> FALSE, rec |-> BaseRecord]
NoRender == [k |-> "none", s |-> NoSample]
\* `wants` says whether there is a wanted sample.
NoAnchors == [builds |-> <<>>, samples |-> <<>>, wants |-> FALSE, wanted |-> NoSample, refused |-> FALSE]

\* The bytes of a build's table, plain or with its program: an identity, as the code compares them.
ContentOf(es, b, t) == [b |-> IF t THEN b ELSE es[b].c, t |-> t]

\* `currentEvaluationId`: 0 while an edit is on its way.
CurrentOf(e, s) == IF e = s THEN 0 ELSE e
Current == CurrentOf(ev, sup)
\* `isBuiltFromRecord`
FromRecord(b) == evals[b].rec = rec

\* How many kernel requests there have been: a build past this number was asked for later.
Asked == Len(evals) + (IF run.on THEN 1 ELSE 0)

---------------------------------------------------------------------------
(* The program lane: `planTableStep`, `awaitedByStep` *)

\* What the program in hand makes of some values, whatever is on screen.
Drawable(value) == \A q \in Params : value[q] # evals[prog.b].value[q] => q = "exact" /\ value[q] \in Guard

ProgramShown == prog.b # 0 /\ checks = {} /\ \A p \in Panes : shown[p].c = prog.c

\* `tableWithoutProgram`: a pane has a table, and the build's program was not asked for.
Unasked == /\ Current # 0
           /\ ans.b # ev
           /\ \E p \in Panes : HasTable(shown, p) /\ shown[p].c # ContentOf(evals, ev, TRUE)

DrawExpected(s) ==
  IF prog.b # 0 THEN Drawable(Full(s))
  ELSE ev \notin unchecked /\ (s.par = "exact" \/ ~known)

\* `awaitedByStep`
AwaitedByStep(s) ==
  IF Current = 0 \/ (\E p \in Panes : ~HasTable(shown, p)) \/ ~DrawExpected(s) THEN "none"
  ELSE IF prog.b # 0 /\ checks # {} THEN "check"
  ELSE IF Unasked THEN "program"
  ELSE IF ans.b = ev /\ ans.has /\ (\E p \in Panes : shown[p].c # ContentOf(evals, ev, TRUE)) THEN "program"
  ELSE "none"

\* `awaitedByScrub`
Awaited(s) == IF rend.k = "scrub" /\ (step = "kernel" \/ ~evals[ev].tr) THEN "none" ELSE AwaitedByStep(s)

\* `isKernelDrag`: a drag goes over to the program of its own last build only.
KernelDrag ==
  /\ rend.k = "scrub"
  /\ \/ step = "kernel"
     \/ /\ Fault # "any-program"
        /\ ~evals[ev].tr \/ prog.b = 0 \/ prog.b # Current

---------------------------------------------------------------------------
(* The estimates: `planEstimate`, `estimatePatch`, `withAnchor`, `isBetweenAnswers` *)

Structure(value) == IF "first" \in Params THEN value["first"] \in Breaks ELSE FALSE
Min(a, b) == IF a < b THEN a ELSE b
Max(a, b) == IF a < b THEN b ELSE a

\* `planEstimate`, whose rules are proved in Estimate.lean and Anchors.lean.
Estimable(an, sh, value) ==
  LET bs == an.builds
      n == bs[1]
      changed == {q \in Params : \E i \in 2..Len(bs) : bs[i].value[q] # n.value[q]}
      other(i) == Structure(bs[i].value) # Structure(n.value)
  IN /\ known
     /\ ~an.refused \/ Fault = "refusal-forgotten"
     /\ \A p \in Panes : sh[p].c = n.c
     /\ changed = {"first"}
     /\ \A q \in Params \ {"first"} : value[q] = n.value[q] \/ Fault = "other-parameter-ignored"
     \* Two answers at two values, with none of another structure since.
     /\ \E i \in 2..Len(bs) : bs[i].value # n.value /\ \A j \in 2..i : ~other(j)
     /\ ~\E i \in 2..Len(bs) :
          /\ other(i)
          /\ Min(n.value["first"], value["first"]) <= bs[i].value["first"]
          /\ bs[i].value["first"] <= Max(n.value["first"], value["first"])

IsAnchorContent(an, c) == \E i \in 1..Len(an.builds) : an.builds[i].c = c

\* `isBetweenAnswers`: the panes show different answers of the drag.
Between(an, sh) ==
  /\ an.builds # <<>>
  /\ \E p \in Panes : sh[p].c # an.builds[1].c
  /\ \A p \in Panes : IsAnchorContent(an, sh[p].c)

\* `estimatePatch`: the preview and the anchors after a sample the picture should show.
EstimatePatch(pv, an, sh, s, isScrub) ==
  IF an.builds = <<>> THEN [preview |-> pv, anchors |-> an]
  ELSE LET next == [an EXCEPT !.wants = TRUE, !.wanted = s] IN
    IF pv.k = "program" \/ (pv.k = "estimate" /\ Between(an, sh) /\ Fault # "between-ignored")
    THEN [preview |-> pv, anchors |-> next]
    ELSE IF Estimable(an, sh, Full(s))
    THEN [preview |-> [k |-> "estimate", c |-> an.builds[1].c, value |-> Full(s), released |-> ~isScrub,
                       free |-> TRUE, asked |-> Asked],
          anchors |-> next]
    ELSE [preview |-> IF pv.k = "estimate" THEN NoPreview ELSE pv, anchors |-> next]

Cut(s, n) == SubSeq(s, 1, Min(Len(s), n))

\* `withAnchor`: the anchors once build b is on screen with content c.
WithAnchor(an, b, c) ==
  LET at == {i \in 1..Len(an.builds) : an.builds[i].b = b}
      noted == {i \in 1..Len(an.samples) : an.samples[i].b = b}
      sample == an.samples[CHOOSE i \in noted : TRUE].s
  IN IF ~Flag /\ Fault # "flag-ignored" THEN NoAnchors
     ELSE IF at # {}
     THEN IF IsAnchorContent(an, c) THEN an
          ELSE [an EXCEPT !.builds = [i \in 1..Len(an.builds) |->
                 IF i \in at THEN [an.builds[i] EXCEPT !.c = c] ELSE an.builds[i]]]
     ELSE IF evals[b].tr
     THEN IF noted = {} THEN an
          ELSE [an EXCEPT !.builds = Cut(<<[b |-> b, c |-> c, value |->
                 IF Fault = "wanted-is-answer" /\ rend.k = "scrub" THEN Full(rend.s) ELSE Full(sample)]>> \o an.builds,
                 Kept)]
     ELSE IF b # Current \/ ~FromRecord(b) THEN NoAnchors
     ELSE LET newest == [b |-> b, c |-> c, value |-> rec] IN
       IF Fault = "commit-keeps-answers" THEN [an EXCEPT !.builds = Cut(<<newest>> \o an.builds, Kept)]
       ELSE [NoAnchors EXCEPT !.builds = <<newest>>]

\* `noteSample`
WithSample(an, b, s) ==
  IF an.builds = <<>> THEN an ELSE [an EXCEPT !.samples = Cut(<<[b |-> b, s |-> s]>> \o an.samples, Kept)]

---------------------------------------------------------------------------
(* What the panes draw, and what may be captured *)

\* `panesOfPreview`
DrawnBy(pv, sh, p) == pv.k # "none" /\ sh[p].c = pv.c
\* `tablesPatch`: a preview ends with the last pane that draws it.
Kept_(pv, sh) == IF pv.k # "none" /\ Fault # "table-keeps-preview" /\ ~\E p \in Panes : sh[p].c = pv.c THEN NoPreview ELSE pv

\* `isUncommittedPreview`, which refuses a capture.
Uncommitted(pv) == pv.k # "none" /\ (~pv.released \/ (pv.k = "estimate" /\ Fault # "capture-released"))

---------------------------------------------------------------------------
Init ==
  /\ act = Label(<<"Init">>)
  /\ rec = BaseRecord
  /\ rend = NoRender
  /\ run = NoRun
  /\ evals = <<[value |-> BaseRecord, tr |-> FALSE, rec |-> BaseRecord, ok |-> TRUE, c |-> 1]>>
  /\ ev = 1
  /\ sup = 0
  /\ st = "idle"
  /\ preview = NoPreview
  /\ shown = [p \in Panes |-> [b |-> 1, c |-> [b |-> 1, t |-> Warm]]]
  /\ prog = IF Warm THEN [b |-> 1, c |-> [b |-> 1, t |-> TRUE]] ELSE NoProgram
  /\ ans = [b |-> IF Warm THEN 1 ELSE 0, has |-> Warm]
  /\ known = Warm
  /\ step = "none"
  /\ vain = 0
  /\ checks = {}
  /\ unchecked = {}
  /\ anchors = IF Flag \/ Fault = "flag-ignored"
               THEN [NoAnchors EXCEPT !.builds = <<[b |-> 1, c |-> [b |-> 1, t |-> Warm], value |-> BaseRecord]>>]
               ELSE NoAnchors
  /\ drag = [on |-> FALSE, par |-> "none", at |-> Base, pend |-> FALSE, sent |-> FALSE]
  /\ used = [drags |-> 0, moves |-> 0, fails |-> 0, refusals |-> 0, bare |-> 0, unchecked |-> 0, leaves |-> 0]

Count(f) == used' = [used EXCEPT ![f] = @ + 1]

---------------------------------------------------------------------------
(* The person and the pump *)

Start(q, v) ==
  /\ ~drag.on
  /\ used.drags < MaxDrags
  /\ v # rec[q]
  /\ drag' = [on |-> TRUE, par |-> q, at |-> v, pend |-> TRUE, sent |-> FALSE]
  /\ used' = [used EXCEPT !.drags = @ + 1, !.moves = 0]
  /\ act' = Label(<<"Start", q, v>>)
  /\ UNCHANGED <<rec, rend, run, evals, ev, sup, st, preview, shown, prog, ans, known, step, vain, checks, unchecked,
                 anchors>>

\* The program draws the drag, or the kernel has it to its end.
Settled == preview.k = "program" \/ (rend.k = "scrub" /\ step = "kernel")

Move(v) ==
  /\ drag.on
  /\ v # drag.at
  /\ IF Endless THEN ~Settled /\ ~drag.pend /\ used' = used ELSE used.moves < MaxMoves /\ Count("moves")
  /\ drag' = [drag EXCEPT !.at = v, !.pend = TRUE]
  /\ act' = Label(<<"Move", v>>)
  /\ UNCHANGED <<rec, rend, run, evals, ev, sup, st, preview, shown, prog, ans, known, step, vain, checks, unchecked,
                 anchors>>

Sample == [par |-> drag.par, v |-> drag.at, rec |-> rec]

\* `scrubRequest` with a program's step: no kernel run, and the state stays.
DrawnByProgram(s) ==
  /\ ~KernelDrag
  /\ ProgramShown
  /\ Drawable(Full(s))

\* `scrubParameters`. The state `error` does not hear it.
Scrub ==
  /\ drag.on /\ drag.pend
  /\ st # "loading"
  /\ drag' = [drag EXCEPT !.pend = FALSE, !.sent = TRUE]
  /\ act' = Label(<<"Scrub">>)
  /\ LET s == Sample IN
     IF st = "error"
     THEN UNCHANGED <<rend, run, sup, st, preview, step, vain, anchors>>
     ELSE IF DrawnByProgram(s)
     THEN /\ preview' = [k |-> "program", c |-> prog.c, value |-> Full(s), released |-> FALSE, free |-> FALSE,
                         asked |-> Asked]
          /\ step' = "program"
          /\ UNCHANGED <<rend, run, sup, st, vain, anchors>>
     ELSE /\ Len(evals) < MaxBuilds
          /\ rend' = [k |-> "scrub", s |-> s]
          /\ run' = [on |-> TRUE, value |-> Full(s), tr |-> TRUE, rec |-> rec]
          /\ st' = "loading"
          \* `planTableStep` refuses the value, `isKernelDrag` holds the lane, or nothing planned it.
          /\ IF (KernelDrag /\ step = "kernel") \/ (~KernelDrag /\ ProgramShown)
             THEN step' = "kernel" /\ UNCHANGED vain
             ELSE LET awaited == Awaited(s)
                      waits == IF rend.k # "scrub" THEN 0 ELSE vain + (IF awaited = "program" THEN 1 ELSE 0)
                  IN /\ vain' = waits
                     /\ step' = IF awaited # "none" /\ waits < (IF Fault = "endless-waits" THEN 99 ELSE VainLimit)
                                THEN "none" ELSE "kernel"
          /\ LET next == EstimatePatch(preview, anchors, shown, s, TRUE) IN
             preview' = next.preview /\ anchors' = next.anchors
          /\ UNCHANGED sup
  /\ UNCHANGED <<rec, evals, ev, shown, prog, ans, known, checks, unchecked, used>>

\* `selectIsTableOwed`
Owed == rend.k = "scrub" /\ evals[ev].tr /\ evals[ev].ok /\ \E p \in Panes : shown[p].b # ev

\* `estimateParameters` with a sample, which the pump sends while it holds that sample back.
EstimateAhead ==
  /\ drag.on /\ drag.pend /\ drag.sent
  /\ st = "loading" \/ (st = "idle" /\ Owed)
  /\ anchors.builds # <<>>
  /\ rend.k = "scrub"
  /\ LET next == EstimatePatch(preview, anchors, shown, Sample, TRUE) IN
     preview' = next.preview /\ anchors' = next.anchors
  /\ act' = Label(<<"EstimateAhead">>)
  /\ vain' = IF Fault = "estimate-counts-as-wait" THEN Min(vain + 1, VainLimit) ELSE vain
  /\ UNCHANGED <<rec, rend, run, evals, ev, sup, st, shown, prog, ans, known, step, checks, unchecked, drag,
                 used>>

DragOver == drag' = [on |-> FALSE, par |-> "none", at |-> Base, pend |-> FALSE, sent |-> FALSE]

\* The release writes the record, then `commitParameters` asks for its build. In `error` the watched document asks.
Commit ==
  /\ drag.on
  /\ drag.at # rec[drag.par]
  /\ Len(evals) < MaxBuilds
  /\ LET next == [rec EXCEPT ![drag.par] = drag.at] IN
     /\ rec' = next
     /\ run' = [on |-> TRUE, value |-> next, tr |-> FALSE, rec |-> next]
  /\ rend' = [k |-> "commit", s |-> NoSample]
  /\ st' = "loading"
  /\ IF st = "error" THEN UNCHANGED <<sup, preview>>
     ELSE /\ sup' = ev
          /\ preview' = IF preview.k = "none" THEN preview ELSE [preview EXCEPT !.released = TRUE]
  \* A commit with no sample before it says nothing of what an earlier drag wanted. In `error` nothing is wanted.
  /\ anchors' = IF rend.k = "scrub" \/ Fault = "commit-keeps-wanted" THEN anchors
                ELSE [anchors EXCEPT !.wants = FALSE, !.wanted = NoSample]
  /\ DragOver
  /\ act' = Label(<<"Commit">>)
  /\ UNCHANGED <<evals, ev, shown, prog, ans, known, step, vain, checks, unchecked, used>>

\* `cancelledPreview`: the committed values, drawn by the program that had taken the drag over.
CancelledPreview ==
  IF preview.k = "program" /\ rend.k = "scrub" /\ ProgramShown /\ Drawable(rend.s.rec)
  THEN [k |-> "program", c |-> prog.c, value |-> rend.s.rec, released |-> TRUE, free |-> TRUE, asked |-> Asked]
  ELSE NoPreview

\* `restoreParameters`
Restored ==
  IF rend.k = "scrub"
  THEN /\ Len(evals) < MaxBuilds
       /\ rend' = NoRender
       /\ run' = [on |-> TRUE, value |-> rec, tr |-> FALSE, rec |-> rec]
       /\ sup' = ev
       /\ st' = "loading"
       /\ IF Fault = "cancel-keeps-wanted" /\ preview.k # "estimate"
          THEN preview' = CancelledPreview /\ UNCHANGED anchors
          ELSE LET next == EstimatePatch(preview, anchors, shown, [NoSample EXCEPT !.rec = rend.s.rec], FALSE)
               IN /\ anchors' = next.anchors
                  \* A patch that keeps the preview says nothing of it, so the cancelled one stands.
                  /\ preview' = IF next.preview # preview THEN next.preview ELSE CancelledPreview
  ELSE preview' = NoPreview /\ UNCHANGED <<rend, run, sup, st, anchors>>

Cancel ==
  /\ drag.on
  /\ IF drag.sent THEN Restored ELSE UNCHANGED <<rend, run, sup, st, preview, anchors>>
  /\ DragOver
  /\ act' = Label(<<"Cancel">>)
  /\ UNCHANGED <<rec, evals, ev, shown, prog, ans, known, step, vain, checks, unchecked, used>>

\* A release at the record's own value writes nothing, so no build follows.
ReleaseUnchanged ==
  /\ drag.on
  /\ drag.at = rec[drag.par]
  /\ IF ~drag.sent THEN UNCHANGED <<rend, run, sup, st, preview, anchors>>
     ELSE IF preview.k = "program" /\ Uncommitted(preview) THEN Restored
     ELSE /\ IF anchors.builds # <<>> /\ rend.k = "scrub"
             THEN /\ anchors' = [anchors EXCEPT !.wants = FALSE, !.wanted = NoSample]
                  /\ preview' = IF preview.k = "estimate" THEN NoPreview ELSE preview
             ELSE UNCHANGED <<preview, anchors>>
          /\ UNCHANGED <<rend, run, sup, st>>
  /\ DragOver
  /\ act' = Label(<<"ReleaseUnchanged">>)
  /\ UNCHANGED <<rec, evals, ev, shown, prog, ans, known, step, vain, checks, unchecked, used>>

---------------------------------------------------------------------------
(* The kernel, the program and the panes *)

Bytes(value) ==
  LET same == {i \in 1..Len(evals) : evals[i].ok /\ evals[i].value = value}
  IN IF SameBytes /\ same # {} THEN evals[CHOOSE i \in same : \A j \in same : i <= j].c ELSE Len(evals) + 1

\* `documentEvaluated`, and the state after it.
Answered(ok) ==
  LET b == Len(evals) + 1
      noted == IF run.tr /\ rend.k = "scrub" THEN WithSample(anchors, b, rend.s) ELSE anchors
  IN /\ run.on
     /\ evals' = Append(evals, [value |-> run.value, tr |-> run.tr, rec |-> run.rec, ok |-> ok, c |-> Bytes(run.value)])
     /\ ev' = b
     /\ sup' = 0
     /\ run' = NoRun
     /\ st' = IF ok THEN "idle" ELSE "error"
     /\ preview' = IF ok THEN preview ELSE NoPreview
     \* A failed build brings no table, and the picture has nowhere to go on to.
     /\ anchors' = IF ok \/ Fault = "failure-keeps-wanted" THEN noted
                   ELSE [noted EXCEPT !.wants = FALSE, !.wanted = NoSample]
     /\ UNCHANGED <<rec, rend, shown, prog, ans, known, step, vain, checks, unchecked, drag>>

KernelAnswers == Answered(TRUE) /\ act' = Label(<<"KernelAnswers">>) /\ UNCHANGED used
KernelFails == used.fails < MaxFails /\ Answered(FALSE) /\ act' = Label(<<"KernelFails">>) /\ Count("fails")

\* `tableProgramAnswered`: the actor of `idle` asks for one build at a time.
ProgramAnswers(has) ==
  /\ ProgramComes
  /\ st = "idle"
  /\ Unasked
  /\ AskAnyTime \/ (rend.k = "scrub" => Awaited(rend.s) = "program")
  /\ ans' = [b |-> ev, has |-> has]
  /\ IF has THEN used' = used ELSE used.bare < MaxNoProgram /\ Count("bare")
  /\ act' = Label(<<"ProgramAnswers", IF has THEN "yes" ELSE "no">>)
  /\ UNCHANGED <<rec, rend, run, evals, ev, sup, st, preview, shown, prog, known, step, vain, checks, unchecked,
                 anchors, drag>>

\* `selectCadIsTableLate`: a sample's table that comes after the next answer does not take the place of the program's step,
\* unless it was asked for after that step was made.
IsLate(p, b) ==
  /\ evals[b].tr /\ b # ev
  /\ b <= preview.asked \/ Fault = "newer-table-late"
  /\ preview.k = "program" /\ DrawnBy(preview, shown, p)
  /\ Fault # "late-table-shown"

\* `tableShown`: `showTable`, then what is left of the preview.
PaneShows(p, b, t) ==
  /\ b \in 1..Len(evals)
  /\ evals[b].ok
  /\ b >= shown[p].b
  /\ ~IsLate(p, b)
  /\ t => ans.b = b /\ ans.has
  \* The program is there to stay: a pane does not go back to the plain table.
  /\ b = shown[p].b => ~HasTable(shown, p) \/ (t /\ ~shown[p].c.t)
  /\ LET c == ContentOf(evals, b, t)
         sh == [shown EXCEPT ![p] = [b |-> b, c |-> c]]
         an == WithAnchor(anchors, b, c)
         kept == Kept_(preview, sh)
         isOwn == b = Current /\ FromRecord(b)
         values == IF evals[b].tr /\ rend.k = "scrub" /\ rend.s.par \in Params
                   THEN [rec EXCEPT ![rend.s.par] = rend.s.v] ELSE rec
         adopts == isOwn /\ t /\ b \notin unchecked /\ values = evals[b].value
     IN /\ shown' = sh
        /\ IF an.wants
           THEN LET next == EstimatePatch(kept, an, sh, an.wanted, rend.k = "scrub") IN
                preview' = next.preview /\ anchors' = next.anchors
           ELSE /\ anchors' = an
                \* A commit can bring the very bytes the drag ended on.
                /\ preview' = IF kept.k = "estimate" /\ ~evals[b].tr /\ kept.c = c /\ Fault # "same-bytes-kept"
                              THEN NoPreview ELSE kept
        /\ checks' = IF isOwn /\ prog.b # 0 /\ prog.b # b /\ ~evals[b].tr /\ evals[prog.b].value # values
                     THEN checks \cup {b} ELSE checks
        /\ prog' = IF adopts THEN [b |-> b, c |-> c] ELSE prog
        /\ known' = (known \/ adopts)
  /\ act' = Label(<<"PaneShows", p, b, IF t THEN "program" ELSE "plain">>)
  /\ UNCHANGED <<rec, rend, run, evals, ev, sup, st, ans, step, vain, unchecked, drag, used>>

\* `tableCompared`: the table is as the program says, or the comparison could not be made.
Compared(b, made) ==
  /\ b \in checks /\ \A other \in checks : b <= other
  /\ checks' = checks \ {b}
  /\ IF made THEN UNCHANGED <<prog, unchecked, used>>
     ELSE /\ used.unchecked < MaxUnchecked
          /\ Count("unchecked")
          /\ prog' = NoProgram
          /\ unchecked' = unchecked \cup {b} \cup (IF prog.b = 0 THEN {} ELSE {prog.b})
  /\ act' = Label(<<"Compared", IF made THEN "yes" ELSE "no", b>>)
  /\ UNCHANGED <<rec, rend, run, evals, ev, sup, st, preview, shown, ans, known, step, vain, anchors, drag>>

\* `previewRefused`: a pane cannot draw the step.
Refuse ==
  /\ preview.k # "none"
  /\ st # "error"
  /\ used.refusals < MaxRefusals
  /\ Count("refusals")
  /\ IF preview.k = "estimate"
     THEN /\ preview' = NoPreview
          /\ anchors' = [anchors EXCEPT !.refused = TRUE]
          /\ UNCHANGED <<rend, run, st, step>>
     ELSE IF Fault = "refused-cancel-stays" /\ step = "kernel" THEN UNCHANGED <<rend, run, st, step, preview, anchors>>
     \* The kernel's table is on its way, for a cancel's values as for a commit's.
     ELSE IF preview.free \/ (preview.released /\ Fault # "refused-commit-resent")
     THEN step' = "kernel" /\ preview' = NoPreview /\ UNCHANGED <<rend, run, st, anchors>>
     ELSE IF step = "kernel" THEN UNCHANGED <<rend, run, st, step, preview, anchors>>
     ELSE /\ Len(evals) < MaxBuilds
          /\ drag.on
          /\ rend' = [k |-> "scrub", s |-> [par |-> drag.par, v |-> preview.value[drag.par],
                                                 rec |-> IF Fault = "refused-loses-record" THEN BaseRecord ELSE rec]]
          /\ run' = [on |-> TRUE, value |-> preview.value, tr |-> TRUE, rec |-> rec]
          /\ st' = "loading"
          /\ step' = "kernel"
          /\ UNCHANGED <<preview, anchors>>
  /\ act' = Label(<<"Refuse">>)
  /\ UNCHANGED <<rec, evals, ev, sup, shown, prog, ans, known, vain, checks, unchecked, drag>>

\* `tableUnavailable`: a pane has nothing to put on screen.
PaneLeaves(p) ==
  /\ used.leaves < MaxLeaves
  /\ HasTable(shown, p)
  /\ Count("leaves")
  /\ shown' = [shown EXCEPT ![p].c = NoContent]
  /\ preview' = Kept_(preview, shown')
  /\ act' = Label(<<"PaneLeaves", p>>)
  /\ UNCHANGED <<rec, rend, run, evals, ev, sup, st, prog, ans, known, step, vain, checks, unchecked, anchors, drag>>

---------------------------------------------------------------------------
Next ==
  \/ \E q \in Params, v \in Values : Start(q, v)
  \/ \E v \in Values : Move(v)
  \/ Scrub
  \/ EstimateAhead
  \/ Commit
  \/ Cancel
  \/ ReleaseUnchanged
  \/ KernelAnswers
  \/ KernelFails
  \/ \E has \in BOOLEAN : ProgramAnswers(has)
  \/ \E p \in Panes, b \in 1..MaxBuilds, t \in BOOLEAN : PaneShows(p, b, t)
  \/ \E b \in 1..MaxBuilds, made \in BOOLEAN : Compared(b, made)
  \/ Refuse
  \/ \E p \in Panes : PaneLeaves(p)

Spec == Init /\ [][Next]_vars

\* Each pane gets the last table in the end, and its program when there is one.
Arrives(p) == \E t \in BOOLEAN : PaneShows(p, ev, t)
PaneArrives(p) == (evals[ev].ok /\ Arrives(p))

LiveSpec ==
  /\ Spec
  /\ WF_vars(\E v \in Values : Move(v))
  /\ WF_vars(Scrub)
  /\ WF_vars(KernelAnswers)
  /\ WF_vars(\E has \in BOOLEAN : ProgramAnswers(has))
  /\ WF_vars(\E b \in 1..MaxBuilds, made \in BOOLEAN : Compared(b, made))
  /\ \A p \in Panes : WF_vars(PaneArrives(p))

---------------------------------------------------------------------------
(* Safety *)

Contents == [b : 0..MaxBuilds, t : BOOLEAN]
Records == [Params -> Values]
Samples == [par : Params \cup {"none"}, v : Values, rec : Records]

TypeOK ==
  /\ rec \in Records
  /\ rend \in [k : {"none", "scrub", "commit"}, s : Samples]
  /\ run \in [on : BOOLEAN, value : Records, tr : BOOLEAN, rec : Records]
  /\ Len(evals) \in 1..MaxBuilds
  /\ ev = Len(evals)
  /\ sup \in {0, ev}
  /\ st \in {"idle", "loading", "error"}
  /\ st = "loading" <=> run.on
  /\ preview \in [k : {"none", "program", "estimate"}, c : Contents, value : Records, released : BOOLEAN,
                  free : BOOLEAN, asked : 0..MaxBuilds]
  /\ shown \in [Panes -> [b : 0..MaxBuilds, c : Contents]]
  /\ step \in {"none", "program", "kernel"}
  /\ Len(anchors.builds) <= Kept /\ Len(anchors.samples) <= Kept

IsEstimate == preview.k = "estimate"
Draws(p) == DrawnBy(preview, shown, p)

\* An answer the estimates are made from is a build of the kernel's that did not fail, at the values it was built at.
AnchorsAreAnswers ==
  \A i \in 1..Len(anchors.builds) :
    LET a == anchors.builds[i] IN
    a.b \in 1..Len(evals) /\ evals[a.b].ok /\ a.value = evals[a.b].value /\ a.c.b \in 1..Len(evals)

\* An estimate is drawn over the table of an answer that did not fail, and only the parameter the kernel alone follows is at
\* another value than in that table. Where a late committed table has ended the answers, it is left only in a pane that is
\* behind another.
EstimateOverAnAnswer ==
  IsEstimate => LET b == preview.c.b IN
    /\ b \in 1..Len(evals) /\ evals[b].ok
    /\ \A q \in Params \ {"first"} : preview.value[q] = evals[b].value[q]
    /\ \/ \E i \in 1..Len(anchors.builds) : anchors.builds[i].c.b = b
       \/ \E p \in Panes : shown[p].b > b

\* Once every pane has the newest answer, no estimate is left over one before it.
NewerAnswerEndsEstimate ==
  /\ IsEstimate /\ anchors.builds # <<>>
  /\ \A p \in Panes : HasTable(shown, p) => shown[p].c = anchors.builds[1].c
  => preview.c = anchors.builds[1].c

\* No pane draws an estimate once it shows the table of the commit, or of the cancel, that ended the drag.
CommittedTableEndsEstimate ==
  \A p \in Panes : shown[p].b = ev /\ ~evals[ev].tr => ~(IsEstimate /\ Draws(p))

\* A build that failed leaves no estimate, also when a table from before it comes late.
FailureEndsEstimate == st = "error" => ~IsEstimate

\* After a cancel an estimate is of the committed values.
CancelledEstimateIsRecord == IsEstimate /\ rend.k = "none" => preview.value = rec

\* A pane that could not draw one gets no other in this drag.
RefusalEndsEstimates == anchors.refused => ~IsEstimate

\* A capture is refused wherever an estimate is drawn, also once it is released.
NoEstimateCaptured == \A p \in Panes : IsEstimate /\ Draws(p) => Uncommitted(preview)

\* A table newer than the program's step is never held back: where tables load slower than the kernel builds, a drag past a
\* guard goes on with those that come.
NewerTableIsNotLate == \A p \in Panes : \A b \in 1..Len(evals) : b > preview.asked => ~IsLate(p, b)

\* With the flag off nothing of an estimate is reachable.
FlagOffHasNoEstimate == ~Flag => ~IsEstimate /\ anchors = NoAnchors

\* A drag that is neither the program's nor the kernel's has waited in vain fewer than three times.
WaitsAreBounded == rend.k = "scrub" /\ step = "none" => vain < VainLimit

\* Where the program can draw every value, comes for every build and is not refused, a drag is the kernel's only once it
\* has waited in vain three times. For configurations with those bounds only.
KernelOnlyAfterWaits == rend.k = "scrub" /\ step = "kernel" => vain = VainLimit

---------------------------------------------------------------------------
(* Safety of steps *)

SameDrag == drag.on /\ drag'.on

\* An estimate asks the kernel for nothing and commits nothing: neither the first of a drag nor any after it.
EstimatesAskNothing ==
  [][IsEstimate' /\ preview' # preview /\ drag' = drag => UNCHANGED <<rec, rend, run, evals, ev, step, vain>>]_vars

\* What an earlier drag wanted is not drawn for a commit that sent no sample: it is of other values.
CommitForgetsEarlierDrag == [][rec' # rec /\ ~drag.sent => ~anchors'.wants]_vars

\* A pane drew the program's step of the drag in hand, and now has a sample's table that was asked for before it.
Overrun(p) ==
  /\ preview.k = "program" /\ Draws(p) /\ ~preview.released /\ drag.on
  /\ shown'[p].b # shown[p].b
  /\ evals[shown'[p].b].tr /\ shown'[p].b <= preview.asked

\* No older sample takes the place of the program's step, of this drag or of one before it.
ProgramNotOverrun == [][\A p \in Panes : ~Overrun(p)]_vars

\* A refused step that waits for no more than a table on its way goes, whoever has the drag, and asks the kernel for nothing.
RefusedStepEnds ==
  [][used'.refusals > used.refusals /\ (preview.free \/ preview.released)
     => preview'.k = "none" /\ UNCHANGED <<rend, run>>]_vars

\* A sample sent while the program of the drag's last build is on every screen is drawn by it, but for a value it cannot
\* draw, a refusal before, or a drag that is the kernel's already.
ReadyProgramDraws ==
  [][/\ drag.pend /\ ~drag'.pend /\ SameDrag
     /\ st = "idle" /\ ProgramShown /\ prog.b = Current
     /\ Drawable(Full(Sample))
     /\ ~(rend.k = "scrub" /\ step = "kernel")
     /\ rend.k = "scrub" => evals[ev].tr
     => preview'.k = "program" /\ UNCHANGED run]_vars

\* A drag leaves the program for a value it cannot draw, a refusal, or a table that comes on screen.
ProgramKeepsDrag ==
  [][SameDrag /\ step = "program" /\ step' = "kernel" /\ ProgramShown
     => ~Drawable(Full(Sample)) \/ used'.refusals > used.refusals]_vars

\* What the kernel has stays the kernel's to the end of the drag.
KernelKeepsDrag == [][SameDrag /\ rend.k = "scrub" /\ step = "kernel" => step' = "kernel"]_vars

\* One pane's next answer takes no picture from the pane beside it.
PaneBesideKeepsEstimate ==
  [][\A p, q \in Panes :
       /\ p # q /\ IsEstimate /\ Draws(p) /\ Draws(q)
       /\ shown'[q] # shown[q] /\ shown'[p] = shown[p]
       /\ rend.k = "scrub" /\ anchors'.builds # <<>> /\ Between(anchors', shown')
       => DrawnBy(preview', shown', p)]_vars

---------------------------------------------------------------------------
(* Liveness. Quiescent: no drag, no request, no estimate. *)

Quiescent == ~drag.on /\ ~run.on /\ ~IsEstimate

\* A drag that moves on ends on the program or, once its waits have run out, on the kernel.
DragSettles == [](drag.on => <>(Settled \/ ~drag.on))
\* An estimate ends once the drag is over.
EstimateEnds == [](IsEstimate /\ ~drag.on => <>~IsEstimate)
\* A program's step ends once the drag is over, whatever tables were held back for it, unless the next drag begins.
ProgramStepEnds == [](preview.k = "program" /\ ~drag.on => <>(preview.k # "program" \/ drag.on))

---------------------------------------------------------------------------
(* Witnesses: states that must be reachable, or the properties above say nothing. *)

EstimateUnreached == ~IsEstimate
ReleasedEstimateUnreached == ~(IsEstimate /\ preview.released /\ rend.k = "commit")
CancelledEstimateUnreached == ~(IsEstimate /\ rend.k = "none")
TakeoverUnreached == ~(preview.k = "program" /\ rend.k = "scrub")
VainKernelUnreached == ~(step = "kernel" /\ vain = VainLimit)
BetweenUnreached == ~(IsEstimate /\ Between(anchors, shown))
=============================================================================
