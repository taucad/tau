--------------------------- MODULE ComputerGrants ---------------------------
(***************************************************************************)
(* What a linked computer offers, and who may use it.                      *)
(* Written from the Rev0 linked computers charter: decisions LC-D14 and    *)
(* LC-D15, invariants LC-I14 to LC-I19.                                    *)
(*                                                                         *)
(* One computer with its connector, two devices, a few requests. Every     *)
(* request has its own number. A request asks for one effect, so a request *)
(* is also the name of the work it leads to, and of the grant that an      *)
(* answer to it makes.                                                     *)
(*                                                                         *)
(* The path of an effect:                                                  *)
(*   Ask -> (a question and its answer) -> Gate -> WriteLine -> Start      *)
(* The end of an effect:                                                   *)
(*   the work ends by itself, or is asked to stop. Then the connector sees *)
(*   that it is gone, or says that it has not ended.                       *)
(*                                                                         *)
(* The constants in capitals are the guards of the design. All are TRUE    *)
(* (BINDING is "asking") in the target. Each mistake configuration         *)
(* switches one off.                                                       *)
(*                                                                         *)
(* Every step that changes what is on disk is one step here: it is written *)
(* and then it counts. A crash in the middle looks like a crash before it  *)
(* or after it.                                                            *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Devices,    \* the devices of the account: "phone", "pad"
  MaxReq,     \* how many requests are ever made
  MaxWiden,   \* how often the person at the computer turns an offer on
  MaxCrash,   \* how often the connector or the computer goes down
  Answers,    \* the answers a person may give: "no", "once", "thread", "standing"
  Shapes,     \* what a request may ask for, see the sets below
  (* The guards the charter states. *)
  CEILING_CHECKED,        \* the gate refuses an offer that is not turned on
  ONLY_COMPUTER_WIDENS,   \* a device's message never turns an offer on
  QUESTIONS_END,          \* a question has an end time, and no answer is a no
  ANSWER_ONCE,            \* a settled question takes no further answer
  ONCE_SURVIVES_CRASH,    \* a written line with no "done" is never run again
  REVOKED_STAYS,          \* the record of a question outlives its grant
  LOWERING_CUTS,          \* turning an offer off ends its grants
  PHYSICAL_EACH_TIME,     \* only "once" is a valid yes for a machine
  SCOPE_CHECKED,          \* a grant covers its own device and thread only
  JOURNAL_FIRST,          \* the line is on disk before the effect
  CONFIRM_STOP,           \* time running out is not a confirmed stop
  STOP_HAS_BOUND,         \* a stop that gets no reply is reported in time
  (* The guards this model had to add. The charter does not state them. *)
  BINDING,                \* "asking": an answer names the one question.
                          \* "hash": it names only what was asked for.
                          \* "none": it counts for whatever is open.
  CHECK_AT_START,         \* the grant is looked at again as the effect starts
  CUTS_ON_DISK,           \* a revoke is on disk before it counts as taken in
  LEFTOVERS_COUNT,        \* work left from before a crash is still under its grant
  CUT_ENDS_QUESTIONS,     \* an offer turned off ends its open questions
  STOP_NEEDS_NO_GRANT,    \* a stop passes without a live grant
  REMOVAL_ENDS_APPROVED   \* a removed device's approvals end with it

Offers == {"answer", "work", "machine"}   \* "machine" is the physical effect
Projects == {"p1", "p2"}
ProjectOf(t) == IF t = "t3" THEN "p2" ELSE "p1"
Reqs == 1..MaxReq

\* What a request asks for. "what" stands for everything else that is shown: the file, the printer, the folder.
\* Two requests with the same shape have the same hash.
Ask_(d, t, o, w) == [dev |-> d, thread |-> t, offer |-> o, what |-> w]
NoShape == Ask_("none", "none", "none", "none")
\* One offer, seen from two threads, two devices and two projects.
ScopeShapes == {Ask_("phone", "t1", "work", "x"), Ask_("phone", "t2", "work", "x"),
                Ask_("pad", "t1", "work", "x"), Ask_("phone", "t3", "work", "x")}
\* The physical effect, with two files, beside an offer that only answers.
MachineShapes == {Ask_("phone", "t1", "machine", "x"), Ask_("phone", "t1", "machine", "y"),
                  Ask_("phone", "t1", "answer", "x")}
ThreadShapes == {Ask_("phone", "t1", "work", "x"), Ask_("phone", "t2", "work", "x")}
SmallShapes == {Ask_("phone", "t1", "work", "x"), Ask_("pad", "t1", "work", "x")}
LiveShapes == {Ask_("phone", "t1", "work", "x"), Ask_("phone", "t1", "machine", "x")}
AllShapes == ScopeShapes \cup MachineShapes

VARIABLES
  \* At the computer, on disk.
  ceiling,   \* the offers that are on, each for one project
  listed,    \* the devices on the account's list, as the computer knows it
  shape,     \* [Reqs -> what the request asks for]
  q,         \* [Reqs -> "none", "open", "yes", "no", "covered"]: the question, if one was needed
  grant,     \* [Reqs -> "none", "live", "used", "revoked"]: the grant this request's answer made
  len,       \* [Reqs -> how long that grant lasts]
  who,       \* [Reqs -> who gave it: a device or "computer"]
  by,        \* [Reqs -> the grant the request runs under, 0 for none]
  line,      \* [Reqs -> "none", "written", "done", "unknown", "void"]: the journal
  end,       \* [Reqs -> "none", "asked", "confirmed", "notended"]: the stop of the work
  \* At the computer, in memory.
  up,        \* the connector runs
  permit,    \* requests that passed the gate and have not started
  \* Outside the connector.
  proc,      \* [Reqs -> "none", "running", "gone"]: the work itself
  taps,      \* answers people gave on a device. The relay may deliver each at any time, any number of times, or never
  \* Counters and ghosts.
  widened, crashes,
  personOn,  \* ghost: what the ceiling would be from the steps at the computer alone
  starts,    \* ghost: [Reqs -> how often the effect began]
  lost       \* grants whose revoke is in memory only. Always empty with CUTS_ON_DISK

vars == <<ceiling, listed, shape, q, grant, len, who, by, line, end, up, permit, proc, taps,
          widened, crashes, personOn, starts, lost>>

PairOf(s) == <<s.offer, ProjectOf(s.thread)>>
Pair(r) == PairOf(shape[r])
\* The offers that some request can name. Turning on any other one changes nothing, so the model leaves it out.
Pairs == {PairOf(s) : s \in Shapes}
Physical(r) == shape[r].offer = "machine"

TypeOK ==
  /\ ceiling \subseteq (Offers \X Projects) /\ personOn \subseteq (Offers \X Projects)
  /\ listed \subseteq Devices
  /\ shape \in [Reqs -> Shapes \cup {NoShape}]
  /\ q \in [Reqs -> {"none", "open", "yes", "no", "covered"}]
  /\ grant \in [Reqs -> {"none", "live", "used", "revoked"}]
  /\ len \in [Reqs -> {"none", "once", "thread", "standing"}]
  /\ who \in [Reqs -> Devices \cup {"none", "computer"}]
  /\ by \in [Reqs -> 0..MaxReq]
  /\ line \in [Reqs -> {"none", "written", "done", "unknown", "void"}]
  /\ end \in [Reqs -> {"none", "asked", "confirmed", "notended"}]
  /\ up \in BOOLEAN /\ permit \subseteq Reqs /\ lost \subseteq Reqs
  /\ proc \in [Reqs -> {"none", "running", "gone"}]
  /\ taps \subseteq [dev: Devices, req: Reqs, ans: Answers]
  /\ widened \in 0..MaxWiden /\ crashes \in 0..MaxCrash
  /\ starts \in [Reqs -> 0..2]

Init ==
  /\ ceiling = {} /\ personOn = {} /\ listed = Devices
  /\ shape = [r \in Reqs |-> NoShape] /\ q = [r \in Reqs |-> "none"]
  /\ grant = [r \in Reqs |-> "none"] /\ len = [r \in Reqs |-> "none"] /\ who = [r \in Reqs |-> "none"]
  /\ by = [r \in Reqs |-> 0] /\ line = [r \in Reqs |-> "none"] /\ end = [r \in Reqs |-> "none"]
  /\ up = TRUE /\ permit = {} /\ proc = [r \in Reqs |-> "none"] /\ taps = {}
  /\ widened = 0 /\ crashes = 0 /\ starts = [r \in Reqs |-> 0] /\ lost = {}

-----------------------------------------------------------------------------
(* What a grant covers *)

\* The true rule. "Once" covers its own request. "This thread" covers the thread. "Standing" covers the project.
\* Each covers one device and one offer. Nothing but its own "once" covers a machine.
Wider(g, s) ==
  /\ s.offer # "machine" /\ Pair(g) = PairOf(s) /\ shape[g].dev = s.dev
  /\ \/ len[g] = "standing"
     \/ len[g] = "thread" /\ shape[g].thread = s.thread
Covers(g, r) == g = r \/ Wider(g, shape[r])

\* The rule the gate uses for a new request of shape s, with its mistakes.
GateCovers(g, s) ==
  \/ Wider(g, s)
  \/ ~SCOPE_CHECKED /\ len[g] \in {"thread", "standing"} /\ s.offer # "machine" /\ shape[g].offer = s.offer
  \/ ~PHYSICAL_EACH_TIME /\ len[g] = "standing" /\ Pair(g) = PairOf(s) /\ shape[g].dev = s.dev

\* A "once" grant is used when its line is written. For that one request it still counts until it is revoked.
LiveFor(g, r) == g # 0 /\ (grant[g] = "live" \/ (grant[g] = "used" /\ g = r))

-----------------------------------------------------------------------------
(* The ceiling *)

\* The person turns an offer on, at the computer.
WidenAtComputer(o, p) ==
  /\ up /\ widened < MaxWiden /\ <<o, p>> \notin ceiling
  /\ ceiling' = ceiling \cup {<<o, p>>} /\ personOn' = personOn \cup {<<o, p>>}
  /\ widened' = widened + 1
  /\ UNCHANGED <<listed, shape, q, grant, len, who, by, line, end, up, permit, proc, taps, crashes, starts, lost>>

\* A device, or the agent through it, asks for more. The computer refuses, so the target has no such step.
WidenByMessage(o, p) ==
  /\ ~ONLY_COMPUTER_WIDENS /\ up /\ <<o, p>> \notin ceiling
  /\ ceiling' = ceiling \cup {<<o, p>>}
  /\ UNCHANGED <<listed, shape, q, grant, len, who, by, line, end, up, permit, proc, taps, widened, crashes,
                 personOn, starts, lost>>

\* End the grants in S and ask the work under them to stop. All of it is one write and one step.
Cut(S) ==
  /\ grant' = [g \in Reqs |-> IF g \in S THEN "revoked" ELSE grant[g]]
  /\ end' = [r \in Reqs |->
       IF by[r] \in S /\ end[r] = "none"
          /\ (line[r] = "written" \/ (line[r] = "unknown" /\ LEFTOVERS_COUNT))
       THEN "asked" ELSE end[r]]
  /\ lost' = IF CUTS_ON_DISK THEN lost ELSE lost \cup S

Held == {g \in Reqs : grant[g] \in {"live", "used"}}

\* Anyone who may use the computer turns an offer off: the person at it, or a device on the list. The result is
\* the same, so the model does not say who. A late or repeated message is this step at a later time.
Lower(o, p) ==
  /\ up /\ <<o, p>> \in ceiling
  /\ ceiling' = ceiling \ {<<o, p>>} /\ personOn' = personOn \ {<<o, p>>}
  /\ Cut(IF LOWERING_CUTS THEN {g \in Held : Pair(g) = <<o, p>>} ELSE {})
  /\ q' = [r \in Reqs |-> IF CUT_ENDS_QUESTIONS /\ q[r] = "open" /\ Pair(r) = <<o, p>> THEN "no" ELSE q[r]]
  /\ UNCHANGED <<listed, shape, len, who, by, line, up, permit, proc, taps, widened, crashes, starts>>

\* The same for one grant.
Revoke(g) ==
  /\ up /\ g \in Held /\ Cut({g})
  /\ UNCHANGED <<ceiling, listed, shape, q, len, who, by, line, up, permit, proc, taps, widened, crashes,
                 personOn, starts>>

\* The computer takes in that a device is off the account's list. It never comes back.
Remove(d) ==
  /\ up /\ d \in listed
  /\ listed' = listed \ {d}
  /\ Cut({g \in Held : shape[g].dev = d \/ (REMOVAL_ENDS_APPROVED /\ who[g] = d)})
  /\ q' = [r \in Reqs |-> IF q[r] = "open" /\ shape[r].dev = d THEN "no" ELSE q[r]]
  /\ UNCHANGED <<ceiling, shape, len, who, by, line, up, permit, proc, taps, widened, crashes, personOn, starts>>

-----------------------------------------------------------------------------
(* Requests, questions and answers *)

\* The agent, a device or the relay asks for an effect. Any shape may come at any time.
\* A live grant covers it, or it is refused at once, or a question opens.
Ask(r, s) ==
  /\ up /\ q[r] = "none" /\ (\A e \in 1..(r - 1) : q[e] # "none")
  /\ shape' = [shape EXCEPT ![r] = s]
  /\ LET allowed == s.dev \in listed /\ (~CEILING_CHECKED \/ PairOf(s) \in ceiling)
         cover == {g \in 1..(r - 1) : grant[g] = "live" /\ GateCovers(g, s)}
     IN \/ /\ ~allowed /\ q' = [q EXCEPT ![r] = "no"] /\ UNCHANGED by
        \/ /\ allowed /\ cover = {} /\ q' = [q EXCEPT ![r] = "open"] /\ UNCHANGED by
        \/ /\ allowed /\ \E g \in cover : by' = [by EXCEPT ![r] = g]
           /\ q' = [q EXCEPT ![r] = "covered"]
  /\ UNCHANGED <<ceiling, listed, grant, len, who, line, end, up, permit, proc, taps, widened, crashes,
                 personOn, starts, lost>>

\* A person answers on a device. The answer is sealed: the relay cannot make one or change one.
\* A tap does nothing until it is delivered, so a tap on an old question is the same as an earlier tap that is late.
Tap(d, r, a) ==
  /\ q[r] = "open" /\ ~\E m \in taps : m.dev = d /\ m.req = r
  /\ taps' = taps \cup {[dev |-> d, req |-> r, ans |-> a]}
  /\ UNCHANGED <<ceiling, listed, shape, q, grant, len, who, by, line, end, up, permit, proc, widened, crashes,
                 personOn, starts, lost>>

\* A machine takes only "once" as a yes.
ValidAnswer(r, a) == a \in {"no", "once"} \/ ~Physical(r) \/ ~PHYSICAL_EACH_TIME

Settle(r, a, w) ==
  /\ IF a = "no"
       THEN /\ q' = [q EXCEPT ![r] = "no"] /\ UNCHANGED <<grant, len, who, by>>
       ELSE /\ q' = [q EXCEPT ![r] = "yes"] /\ grant' = [grant EXCEPT ![r] = "live"]
            /\ len' = [len EXCEPT ![r] = a] /\ who' = [who EXCEPT ![r] = w] /\ by' = [by EXCEPT ![r] = r]
  /\ UNCHANGED <<ceiling, listed, shape, line, end, up, permit, proc, taps, widened, crashes, personOn, starts, lost>>

\* The relay delivers an answer, for the first time or again, and the computer applies it to question r.
Deliver(m, r) ==
  /\ up /\ m \in taps /\ m.dev \in listed /\ ValidAnswer(r, m.ans)
  /\ CASE BINDING = "asking" -> m.req = r
       [] BINDING = "hash" -> shape[m.req] = shape[r]
       [] OTHER -> TRUE
  /\ \/ q[r] = "open"
     \/ ~ANSWER_ONCE /\ q[r] \in {"yes", "no"}
     \/ ~REVOKED_STAYS /\ q[r] = "yes" /\ grant[r] = "revoked"
  /\ m.ans # "no" /\ CEILING_CHECKED => Pair(r) \in ceiling
  /\ Settle(r, m.ans, m.dev)

\* The person answers at the computer.
AnswerAtComputer(r, a) ==
  /\ up /\ q[r] = "open" /\ ValidAnswer(r, a)
  /\ a # "no" /\ CEILING_CHECKED => Pair(r) \in ceiling
  /\ Settle(r, a, "computer")

\* The question's time is over by the computer's own clock. No answer is a no.
Expire(r) == QUESTIONS_END /\ up /\ q[r] = "open" /\ Settle(r, "no", "computer")

-----------------------------------------------------------------------------
(* The gate, the journal and the effect *)

Gate(r) ==
  /\ up /\ q[r] \in {"yes", "covered"} /\ line[r] = "none" /\ r \notin permit
  /\ grant[by[r]] = "live"
  /\ permit' = permit \cup {r}
  /\ UNCHANGED <<ceiling, listed, shape, q, grant, len, who, by, line, end, up, proc, taps, widened, crashes,
                 personOn, starts, lost>>

\* The line goes to disk. In the same write a "once" grant is used up.
WriteLine(r) ==
  /\ up /\ line[r] = "none"
  /\ \/ r \in permit /\ LiveFor(by[r], r)
     \/ ~JOURNAL_FIRST /\ proc[r] # "none"
  /\ line' = [line EXCEPT ![r] = "written"]
  /\ grant' = IF len[by[r]] = "once" /\ grant[by[r]] = "live" THEN [grant EXCEPT ![by[r]] = "used"] ELSE grant
  /\ UNCHANGED <<ceiling, listed, shape, q, len, who, by, end, up, permit, proc, taps, widened, crashes,
                 personOn, starts, lost>>

\* The effect begins. The look at the grant and the start are one step: no revoke is taken in between them.
Start(r) ==
  /\ up /\ r \in permit /\ (JOURNAL_FIRST => line[r] = "written")
  /\ CHECK_AT_START => LiveFor(by[r], r) /\ end[r] = "none"
  /\ proc' = [proc EXCEPT ![r] = "running"] /\ permit' = permit \ {r}
  /\ starts' = [starts EXCEPT ![r] = IF @ = 2 THEN 2 ELSE @ + 1]
  /\ UNCHANGED <<ceiling, listed, shape, q, grant, len, who, by, line, end, up, taps, widened, crashes,
                 personOn, lost>>

\* A permit whose grant ended, or whose work was stopped, before it started. The journal says it never began.
Drop(r) ==
  /\ up /\ r \in permit /\ (~LiveFor(by[r], r) \/ end[r] # "none")
  /\ permit' = permit \ {r}
  /\ line' = [line EXCEPT ![r] = IF @ = "written" THEN "void" ELSE @]
  /\ end' = [end EXCEPT ![r] = IF @ = "none" THEN "none" ELSE "confirmed"]
  /\ UNCHANGED <<ceiling, listed, shape, q, grant, len, who, by, up, proc, taps, widened, crashes, personOn,
                 starts, lost>>

-----------------------------------------------------------------------------
(* The end of the work *)

\* The work ends: by itself, or because it was asked to. Nothing makes it obey.
Finish(r) ==
  /\ proc[r] = "running" /\ proc' = [proc EXCEPT ![r] = "gone"]
  /\ UNCHANGED <<ceiling, listed, shape, q, grant, len, who, by, line, end, up, permit, taps, widened, crashes,
                 personOn, starts, lost>>

\* The connector sees that the work is gone. A lost outcome stays unknown, but its stop is confirmed.
SeeGone(r) ==
  /\ up
  /\ \/ line[r] = "written" /\ proc[r] = "gone" /\ r \notin permit
     \/ line[r] = "unknown" /\ proc[r] # "running" /\ end[r] \in {"asked", "notended"}
  /\ line' = [line EXCEPT ![r] = IF @ = "written" THEN "done" ELSE @]
  /\ end' = [end EXCEPT ![r] = IF @ = "none" THEN "none" ELSE "confirmed"]
  /\ UNCHANGED <<ceiling, listed, shape, q, grant, len, who, by, up, permit, proc, taps, widened, crashes,
                 personOn, starts, lost>>

\* The time for a stop is over and nobody saw the work go. That is reported as it is.
ReportNotEnded(r) ==
  /\ up /\ STOP_HAS_BOUND /\ end[r] = "asked" /\ r \notin permit
  /\ end' = [end EXCEPT ![r] = IF CONFIRM_STOP THEN "notended" ELSE "confirmed"]
  /\ UNCHANGED <<ceiling, listed, shape, q, grant, len, who, by, line, up, permit, proc, taps, widened, crashes,
                 personOn, starts, lost>>

\* What the connector may still have to stop, as far as it knows.
MayRun(r) == line[r] \in {"written", "unknown"} /\ end[r] = "none"

\* Someone asks for a stop: w is the person at the computer or a device on the list.
Stop(r, w) ==
  /\ up /\ MayRun(r) /\ w \in listed \cup {"computer"}
  /\ STOP_NEEDS_NO_GRANT \/ w = "computer" \/ grant[by[r]] = "live"
  /\ end' = [end EXCEPT ![r] = "asked"]
  /\ UNCHANGED <<ceiling, listed, shape, q, grant, len, who, by, line, up, permit, proc, taps, widened, crashes,
                 personOn, starts, lost>>

-----------------------------------------------------------------------------
(* Crashes *)

\* The connector dies and its memory is gone. If it dies alone, the work it started may live on. If the computer
\* goes down, its own work ends with it, but a machine that was started goes on.
Crash(whole) ==
  /\ up /\ crashes < MaxCrash /\ up' = FALSE /\ crashes' = crashes + 1 /\ permit' = {}
  /\ proc' = [r \in Reqs |-> IF whole /\ proc[r] = "running" /\ ~Physical(r) THEN "gone" ELSE proc[r]]
  /\ UNCHANGED <<ceiling, listed, shape, q, grant, len, who, by, line, end, taps, widened, personOn, starts, lost>>

\* A line that was written and has no "done" has an unknown outcome. It is never run again.
Restart ==
  /\ ~up /\ up' = TRUE
  /\ IF ONCE_SURVIVES_CRASH
       THEN /\ line' = [r \in Reqs |-> IF line[r] = "written" THEN "unknown" ELSE line[r]] /\ UNCHANGED permit
       ELSE /\ permit' = {r \in Reqs : line[r] = "written"} /\ UNCHANGED line
  /\ grant' = [g \in Reqs |-> IF g \notin lost THEN grant[g]
                              ELSE IF len[g] = "once" /\ line[g] # "none" THEN "used" ELSE "live"]
  /\ lost' = {}
  /\ UNCHANGED <<ceiling, listed, shape, q, len, who, by, end, proc, taps, widened, crashes, personOn, starts>>

-----------------------------------------------------------------------------
Next ==
  \/ \E pair \in Pairs : WidenAtComputer(pair[1], pair[2]) \/ WidenByMessage(pair[1], pair[2]) \/ Lower(pair[1], pair[2])
  \/ \E d \in Devices : Remove(d)
  \/ \E r \in Reqs :
       \/ \E s \in Shapes : Ask(r, s)
       \/ \E a \in Answers : AnswerAtComputer(r, a) \/ \E d \in Devices : Tap(d, r, a)
       \/ \E m \in taps : Deliver(m, r)
       \/ Expire(r) \/ Revoke(r) \/ Gate(r) \/ WriteLine(r) \/ Start(r) \/ Drop(r)
       \/ Finish(r) \/ SeeGone(r) \/ ReportNotEnded(r)
       \/ \E w \in Devices \cup {"computer"} : Stop(r, w)
  \/ \E whole \in BOOLEAN : Crash(whole)
  \/ Restart

Safety == Init /\ [][Next]_vars

\* Fairness is only on the connector's own steps, and each of them needs the connector to run. No person answers,
\* no message arrives, no work obeys and no computer comes back because of fairness.
Fairness == \A r \in Reqs : WF_vars(Expire(r)) /\ WF_vars(Drop(r)) /\ WF_vars(SeeGone(r)) /\ WF_vars(ReportNotEnded(r))

Spec == Safety /\ Fairness

-----------------------------------------------------------------------------
(* Safety *)

\* LC-I14. An effect begins only under a grant that is live at that moment, covers it, and lies in the ceiling,
\* for a device that is on the list.
NoEffectWithoutLiveGrant ==
  [][\A r \in Reqs : starts'[r] # starts[r] =>
       /\ LiveFor(by[r], r) /\ Covers(by[r], r) /\ Pair(r) \in ceiling /\ shape[r].dev \in listed]_vars

\* LC-D14. Nothing runs that is not in the journal.
WrittenBeforeEffect == \A r \in Reqs : proc[r] # "none" => line[r] # "none"

\* LC-I15. Every grant lies inside the ceiling.
GrantInsideCeiling == \A g \in Held : Pair(g) \in ceiling

\* LC-I15, for questions. No question stays open for an offer that is off or a device that is gone, so an old
\* answer finds nothing to settle when the offer is turned on again.
QuestionInsideCeiling == \A r \in Reqs : q[r] = "open" => Pair(r) \in ceiling /\ shape[r].dev \in listed

\* LC-I16. What is on was turned on at the computer, after it was last turned off.
CeilingOnlyByPerson == ceiling \subseteq personOn

\* LC-I16 and LC-I19. A grant exists only if a person gave that answer to that very question.
GrantOnlyByPerson ==
  \A g \in Held : who[g] = "computer" \/ [dev |-> who[g], req |-> g, ans |-> len[g]] \in taps

\* LC-I19. A grant from a device is for exactly what was shown to the person who gave it. This is weaker than
\* GrantOnlyByPerson, which also wants the very question, not only another one with the same content.
GrantForWhatWasShown ==
  \A g \in Held : who[g] = "computer"
                  \/ \E m \in taps : m.dev = who[g] /\ m.ans = len[g] /\ shape[m.req] = shape[g]

\* LC-I17. A revoked grant is never live again.
RevokedStaysRevoked == [][\A g \in Reqs : grant[g] = "revoked" => grant'[g] = "revoked"]_vars

\* LC-I17. A removed device has no grant, and no grant it gave is left.
RemovedLeavesNothing == \A g \in Held : shape[g].dev \in listed /\ who[g] \in listed \cup {"computer"}

\* LC-I17. "Ended" is said only of work that is gone.
NoFalseStop == \A r \in Reqs : end[r] = "confirmed" \/ line[r] \in {"done", "void"} => proc[r] # "running"

\* LC-I18. One request leads to at most one effect, whatever crashes.
OneEffectPerRequest == \A r \in Reqs : starts[r] <= 1

\* LC-I19. A question is settled once. After that no message changes it or makes a grant from it.
SettlesOnce ==
  [][\A r \in Reqs : q[r] \in {"yes", "no"} => q'[r] = q[r] /\ ~(grant[r] # "live" /\ grant'[r] = "live")]_vars

\* LC-I19. What was refused, or got no answer, never runs.
DeniedNeverRuns == \A r \in Reqs : q[r] = "no" => proc[r] = "none" /\ grant[r] = "none"

\* A machine starts only on a yes of its own, for that one start.
PhysicalStartConfirmed ==
  \A r \in Reqs : Physical(r) /\ proc[r] # "none" => q[r] = "yes" /\ by[r] = r /\ len[r] = "once"

\* A stop never waits: for all work that may run, each device on the list and the person at the computer can stop
\* it in one step, whatever question is open and whatever became of the grant.
StopNeverWaits == \A r \in Reqs : up /\ MayRun(r) => \A w \in listed \cup {"computer"} : ENABLED Stop(r, w)

\* What was stopped before it began does not begin.
StoppedNeverStarts == [][\A r \in Reqs : starts'[r] # starts[r] => end[r] = "none"]_vars

-----------------------------------------------------------------------------
(* A smaller picture of a state, used by the safety configurations with two requests. It leaves out only what no step *)
(* and no property of the target reads again: an answer to a settled question, other than the one that made its grant, *)
(* and the giver and the length of a grant that has ended (a machine keeps its length, PhysicalStartConfirmed reads it). *)
(* So two states with one picture go on in the same way. It holds only with ANSWER_ONCE, REVOKED_STAYS, CUTS_ON_DISK *)
(* and BINDING = "asking". No mistake and no liveness configuration uses it. *)
Picture ==
  LET keep(m) == q[m.req] = "open" \/ (m.req \in Held /\ who[m.req] = m.dev /\ len[m.req] = m.ans)
  IN <<ceiling, listed, shape, q, grant, by, line, end, up, permit, proc, widened, crashes, personOn, starts, lost,
       {m \in taps : keep(m)},
       [r \in Reqs |-> IF r \in Held THEN who[r] ELSE "none"],
       [r \in Reqs |-> IF r \in Held \/ Physical(r) THEN len[r] ELSE "none"]>>

-----------------------------------------------------------------------------
(* Liveness *)

\* Work that runs although its grant has ended.
Overdue(r) == proc[r] = "running" /\ ~LiveFor(by[r], r)

\* Quiescence of RevokeEndsWork: no work runs under a grant that has ended, but for work that is reported as not
\* ended. A connector that is down can do nothing. When it is back the promise holds again from there.
Quiet == ~up \/ \A r \in Reqs : Overdue(r) => end[r] = "notended"

\* LC-I17. After a revoke, a removal or a lowered ceiling the work ends or is reported as not ended.
RevokeEndsWork == \A r \in Reqs : Overdue(r) ~> (~up \/ ~Overdue(r) \/ end[r] = "notended")
ComesToRest == []<>Quiet

\* LC-I19. Quiescence: no question is open. Without an answer a question ends, and DeniedNeverRuns says how.
QuestionSettles == \A r \in Reqs : (q[r] = "open") ~> (~up \/ q[r] # "open")

-----------------------------------------------------------------------------
(* Reached: each of these must fail, to show that the model gets there. *)
NeverRunsCovered == \A r \in Reqs : proc[r] = "running" => by[r] = r
NeverStartsMachine == \A r \in Reqs : proc[r] = "running" => ~Physical(r)
NeverLeftRunning == \A r \in Reqs : ~(up /\ line[r] = "unknown" /\ proc[r] = "running" /\ end[r] = "notended")
=============================================================================
