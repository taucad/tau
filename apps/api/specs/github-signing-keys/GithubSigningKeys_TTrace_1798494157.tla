---- MODULE GithubSigningKeys_TTrace_1798494157 ----
EXTENDS Sequences, TLCExt, Toolbox, Naturals, TLC, GithubSigningKeys

_expression ==
    LET GithubSigningKeys_TEExpression == INSTANCE GithubSigningKeys_TEExpression
    IN GithubSigningKeys_TEExpression!expression
----

_trace ==
    LET GithubSigningKeys_TETrace == INSTANCE GithubSigningKeys_TETrace
    IN GithubSigningKeys_TETrace!trace
----

_prop ==
    ~<>[](
        add = ("refused")
        /\
        forget = ("done")
        /\
        removed = (TRUE)
        /\
        there = (TRUE)
        /\
        row = ("none")
        /\
        seen = ("asked")
    )
----

_init ==
    /\ seen = _TETrace[1].seen
    /\ row = _TETrace[1].row
    /\ forget = _TETrace[1].forget
    /\ there = _TETrace[1].there
    /\ add = _TETrace[1].add
    /\ removed = _TETrace[1].removed
----

_next ==
    /\ \E i,j \in DOMAIN _TETrace:
        /\ \/ /\ j = i + 1
              /\ i = TLCGet("level")
        /\ seen  = _TETrace[i].seen
        /\ seen' = _TETrace[j].seen
        /\ row  = _TETrace[i].row
        /\ row' = _TETrace[j].row
        /\ forget  = _TETrace[i].forget
        /\ forget' = _TETrace[j].forget
        /\ there  = _TETrace[i].there
        /\ there' = _TETrace[j].there
        /\ add  = _TETrace[i].add
        /\ add' = _TETrace[j].add
        /\ removed  = _TETrace[i].removed
        /\ removed' = _TETrace[j].removed

\* Uncomment the ASSUME below to write the states of the error trace
\* to the given file in Json format. Note that you can pass any tuple
\* to `JsonSerialize`. For example, a sub-sequence of _TETrace.
    \* ASSUME
    \*     LET J == INSTANCE Json
    \*         IN J!JsonSerialize("GithubSigningKeys_TTrace_1798494157.json", _TETrace)

=============================================================================

 Note that you can extract this module `GithubSigningKeys_TEExpression`
  to a dedicated file to reuse `expression` (the module in the 
  dedicated `GithubSigningKeys_TEExpression.tla` file takes precedence 
  over the module `GithubSigningKeys_TEExpression` below).

---- MODULE GithubSigningKeys_TEExpression ----
EXTENDS Sequences, TLCExt, Toolbox, Naturals, TLC, GithubSigningKeys

expression == 
    [
        \* To hide variables of the `GithubSigningKeys` spec from the error trace,
        \* remove the variables below.  The trace will be written in the order
        \* of the fields of this record.
        seen |-> seen
        ,row |-> row
        ,forget |-> forget
        ,there |-> there
        ,add |-> add
        ,removed |-> removed
        
        \* Put additional constant-, state-, and action-level expressions here:
        \* ,_stateNumber |-> _TEPosition
        \* ,_seenUnchanged |-> seen = seen'
        
        \* Format the `seen` variable as Json value.
        \* ,_seenJson |->
        \*     LET J == INSTANCE Json
        \*     IN J!ToJson(seen)
        
        \* Lastly, you may build expressions over arbitrary sets of states by
        \* leveraging the _TETrace operator.  For example, this is how to
        \* count the number of times a spec variable changed up to the current
        \* state in the trace.
        \* ,_seenModCount |->
        \*     LET F[s \in DOMAIN _TETrace] ==
        \*         IF s = 1 THEN 0
        \*         ELSE IF _TETrace[s].seen # _TETrace[s-1].seen
        \*             THEN 1 + F[s-1] ELSE F[s-1]
        \*     IN F[_TEPosition - 1]
    ]

=============================================================================



Parsing and semantic processing can take forever if the trace below is long.
 In this case, it is advised to uncomment the module below to deserialize the
 trace from a generated binary file.

\*
\*---- MODULE GithubSigningKeys_TETrace ----
\*EXTENDS IOUtils, TLC, GithubSigningKeys
\*
\*trace == IODeserialize("GithubSigningKeys_TTrace_1798494157.bin", TRUE)
\*
\*=============================================================================
\*

---- MODULE GithubSigningKeys_TETrace ----
EXTENDS TLC, GithubSigningKeys

trace == 
    <<
    ([add |-> "idle",forget |-> "idle",removed |-> FALSE,there |-> FALSE,row |-> "none",seen |-> "none"]),
    ([add |-> "checked",forget |-> "idle",removed |-> FALSE,there |-> FALSE,row |-> "none",seen |-> "none"]),
    ([add |-> "asking",forget |-> "idle",removed |-> FALSE,there |-> FALSE,row |-> "asked",seen |-> "none"]),
    ([add |-> "added",forget |-> "idle",removed |-> FALSE,there |-> TRUE,row |-> "asked",seen |-> "none"]),
    ([add |-> "idle",forget |-> "idle",removed |-> FALSE,there |-> TRUE,row |-> "asked",seen |-> "none"]),
    ([add |-> "checked",forget |-> "idle",removed |-> FALSE,there |-> TRUE,row |-> "asked",seen |-> "none"]),
    ([add |-> "checked",forget |-> "marked",removed |-> TRUE,there |-> TRUE,row |-> "asked",seen |-> "none"]),
    ([add |-> "checked",forget |-> "read",removed |-> TRUE,there |-> TRUE,row |-> "asked",seen |-> "asked"]),
    ([add |-> "asking",forget |-> "read",removed |-> TRUE,there |-> TRUE,row |-> "asked",seen |-> "asked"]),
    ([add |-> "asking",forget |-> "done",removed |-> TRUE,there |-> FALSE,row |-> "none",seen |-> "asked"]),
    ([add |-> "added",forget |-> "done",removed |-> TRUE,there |-> TRUE,row |-> "none",seen |-> "asked"]),
    ([add |-> "idle",forget |-> "done",removed |-> TRUE,there |-> TRUE,row |-> "none",seen |-> "asked"]),
    ([add |-> "refused",forget |-> "done",removed |-> TRUE,there |-> TRUE,row |-> "none",seen |-> "asked"])
    >>
----


=============================================================================

---- CONFIG GithubSigningKeys_TTrace_1798494157 ----
CONSTANTS
    RowFirst = TRUE
    LookAgain = TRUE
    RemoveFirst = TRUE
    SweepRuns = TRUE

PROPERTY
    _prop

CHECK_DEADLOCK
    \* CHECK_DEADLOCK off because of PROPERTY or INVARIANT above.
    FALSE

INIT
    _init

NEXT
    _next

CONSTANT
    _TETrace <- _trace

ALIAS
    _expression
=============================================================================
\* Generated on Mon Dec 28 21:42:37 UTC 2026