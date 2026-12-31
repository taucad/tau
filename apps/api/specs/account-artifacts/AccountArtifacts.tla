-------------------------- MODULE AccountArtifacts --------------------------
(***************************************************************************)
(* One answer with the artifacts of all projects of an account. A few      *)
(* workers ask the Git server for one project after the other. The code is *)
(* ArtifactsService.listAll in apps/api.                                   *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Projects,    \* 1..Projects are the caller's, the last changed first
  Most,        \* no more than this many are asked
  AtOnce,      \* how many workers there are
  Deadline,    \* the answer is given after a while, whatever has come
  OneList,     \* all workers take from one list of what is still to be asked
  NamesFailed  \* a project that could not be read is named

VARIABLES
  truth,   \* what the Git server does with each project
  next,    \* what each worker's list has next
  asking,  \* the project each worker waits for, or 0
  asks,    \* how often each project was asked
  said,    \* what the answer says about each project
  late,    \* the time for the answer is over
  given    \* "none", "answer", or "refused" as a whole

vars == <<truth, next, asking, asks, said, late, given>>

All == 1..Projects
Workers == 1..AtOnce
Asked == {p \in All : p <= Most}
List(w) == IF OneList THEN 1 ELSE w

Truths == {"there", "deleted", "failing", "silent", "without"}

TypeOK ==
  /\ truth \in [All -> Truths]
  /\ next \in [Workers -> 1..(Projects + 1)]
  /\ asking \in [Workers -> 0..Projects]
  /\ asks \in [All -> 0..AtOnce]
  /\ said \in [All -> {"nothing", "found", "unread"}]
  /\ late \in BOOLEAN
  /\ given \in {"none", "answer", "refused"}

(* "without" is a server that has no artifacts at all, so it says so for every project. *)
Init ==
  /\ truth \in {t \in [All -> Truths] : (\E p \in All : t[p] = "without") => \A p \in All : t[p] = "without"}
  /\ next = [w \in Workers |-> 1]
  /\ asking = [w \in Workers |-> 0]
  /\ asks = [p \in All |-> 0]
  /\ said = [p \in All |-> IF p > Most THEN "unread" ELSE "nothing"]
  /\ late = FALSE
  /\ given = "none"

Failed == IF NamesFailed THEN "unread" ELSE "nothing"

Take(w) ==
  LET p == next[List(w)] IN
  /\ given = "none" /\ asking[w] = 0 /\ p \in Asked
  /\ next' = [next EXCEPT ![List(w)] = p + 1]
  /\ IF late
       THEN said' = [said EXCEPT ![p] = Failed] /\ UNCHANGED <<asking, asks>>
       ELSE /\ asking' = [asking EXCEPT ![w] = p]
            /\ asks' = [asks EXCEPT ![p] = @ + 1]
            /\ UNCHANGED said
  /\ UNCHANGED <<truth, late, given>>

(* The server answers. A silent one never does. *)
Hear(w) ==
  LET p == asking[w] IN
  /\ given = "none" /\ p # 0 /\ truth[p] # "silent"
  /\ asking' = [asking EXCEPT ![w] = 0]
  /\ said' = CASE truth[p] = "there"   -> [said EXCEPT ![p] = "found"]
               [] truth[p] = "failing" -> [said EXCEPT ![p] = Failed]
               [] OTHER                -> said
  /\ given' = IF truth[p] = "without" THEN "refused" ELSE given
  /\ UNCHANGED <<truth, next, asks, late>>

(* The time is over while a worker waits. *)
GiveUp(w) ==
  /\ given = "none" /\ late /\ asking[w] # 0
  /\ said' = [said EXCEPT ![asking[w]] = Failed]
  /\ asking' = [asking EXCEPT ![w] = 0]
  /\ UNCHANGED <<truth, next, asks, late, given>>

TimeIsOver ==
  /\ Deadline /\ given = "none" /\ ~late /\ late' = TRUE
  /\ UNCHANGED <<truth, next, asking, asks, said, given>>

Give ==
  /\ given = "none"
  /\ \A w \in Workers : asking[w] = 0 /\ next[List(w)] \notin Asked
  /\ given' = "answer"
  /\ UNCHANGED <<truth, next, asking, asks, said, late>>

Next ==
  \/ \E w \in Workers : Take(w) \/ Hear(w) \/ GiveUp(w)
  \/ TimeIsOver \/ Give

Spec ==
  /\ Init /\ [][Next]_vars
  /\ \A w \in Workers : WF_vars(Take(w)) /\ WF_vars(Hear(w)) /\ WF_vars(GiveUp(w))
  /\ WF_vars(TimeIsOver) /\ WF_vars(Give)

(* Whatever the projects do, the caller hears something. *)
AlwaysAnswered == <>(given # "none")
(* The answer is silent only about a project that is deleted. *)
NothingHidden == given = "answer" => \A p \in All : said[p] = "nothing" => truth[p] = "deleted"
(* What it says is so. *)
FoundIsThere == \A p \in All : said[p] = "found" => truth[p] = "there"
(* A project that answers is in the answer, unless the time was over or there are too many. *)
OneDoesNotHideAnother ==
  given = "answer" /\ ~late => \A p \in Asked : truth[p] = "there" => said[p] = "found"
AskedOnce == \A p \in All : asks[p] <= 1
NotTooMany == \A p \in All : asks[p] > 0 => p \in Asked
=============================================================================
