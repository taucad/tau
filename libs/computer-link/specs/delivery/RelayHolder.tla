---------------------------- MODULE RelayHolder ----------------------------
(***************************************************************************)
(* Which relay machine holds one computer (Rev0 linked computers charter,  *)
(* LC-I6). It gives LinkDelivery.tla what its liveness needs: once         *)
(* failures stop, a device's hello reaches the computer.                   *)
(*                                                                         *)
(* The computer has at most one connection at a time, and counts them: a   *)
(* connection is named by its place in that order. The machine it reaches  *)
(* asks the registry to be written down as the holder. That request may    *)
(* arrive late. A machine does not always notice that a connection died,   *)
(* so it may go on passing records it holds.                               *)
(*                                                                         *)
(* Extends the idea of packages/host/specs AttachGeneration: the later     *)
(* generation wins, whatever arrives late.                                 *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  Machines,
  MaxLost,       \* times the computer's connection fails
  MaxRestart,    \* restarts of relay machines, together
  NumberAtDial,  \* the number is fixed when the computer dials; if not, the
                 \* registry gives the next number when a request arrives
  RegistryKeeps, \* the registry's number never falls
  CheckFirst,    \* a machine compares its number with the registry's before
                 \* it acts as the holder
  CurrentOnly    \* the computer takes records only from the connection it has

VARIABLES
  at,       \* at[c]: the machine that connection c went to
  cur,      \* the computer's connection (0: none)
  asking,   \* connections whose request has not reached the registry
  reg,      \* the registry: n the number, c the connection it stands for
  serves,   \* serves[m]: the number m was written down with (0: none)
  stale,    \* the computer has taken a record from another connection
  lost, restarts, forgot

vars == <<at, cur, asking, reg, serves, stale, lost, restarts, forgot>>

Init ==
  /\ at = <<>> /\ cur = 0 /\ asking = {} /\ reg = [n |-> 0, c |-> 0]
  /\ serves = [m \in Machines |-> 0] /\ stale = FALSE
  /\ lost = 0 /\ restarts = 0 /\ forgot = FALSE

Dial(m) ==
  /\ cur = 0 /\ at' = Append(at, m) /\ cur' = Len(at) + 1
  /\ asking' = asking \cup {Len(at) + 1}
  /\ UNCHANGED <<reg, serves, stale, lost, restarts, forgot>>

\* One step at the registry: compare, then write. A request that is refused
\* belongs to a connection that a later one has replaced; its machine closes it.
Register(c) ==
  LET n == IF NumberAtDial THEN c ELSE reg.n + 1 IN
  /\ c \in asking /\ asking' = asking \ {c}
  /\ IF n > reg.n
       THEN /\ reg' = [n |-> n, c |-> c]
            /\ serves' = [serves EXCEPT ![at[c]] = n] /\ UNCHANGED cur
       ELSE /\ cur' = IF cur = c THEN 0 ELSE cur
            /\ UNCHANGED <<reg, serves>>
  /\ UNCHANGED <<at, stale, lost, restarts, forgot>>

\* The computer's side ends. The machine may not notice.
Lose ==
  /\ cur # 0 /\ lost < MaxLost /\ lost' = lost + 1 /\ cur' = 0
  /\ UNCHANGED <<at, asking, reg, serves, stale, restarts, forgot>>

\* A machine restarts and forgets. What it sent to the registry may still come.
Restart(m) ==
  /\ restarts < MaxRestart /\ restarts' = restarts + 1
  /\ serves' = [serves EXCEPT ![m] = 0]
  /\ cur' = IF cur # 0 /\ at[cur] = m THEN 0 ELSE cur
  /\ UNCHANGED <<at, asking, reg, stale, lost, forgot>>

Forget ==                          \* only where the registry may lose its number
  /\ ~RegistryKeeps /\ ~forgot /\ forgot' = TRUE /\ reg' = [n |-> 0, c |-> 0]
  /\ UNCHANGED <<at, cur, asking, serves, stale, lost, restarts>>

\* Any machine hands over a record, on any connection that ever was.
Record(c) ==
  /\ cur # 0 /\ (CurrentOnly => c = cur)
  /\ stale' = (stale \/ c # cur)
  /\ UNCHANGED <<at, cur, asking, reg, serves, lost, restarts, forgot>>

DialAny == \E m \in Machines : Dial(m)
RegisterAny == \E c \in asking : Register(c)
Next == DialAny \/ RegisterAny \/ Lose \/ Forget
        \/ \E m \in Machines : Restart(m)
        \/ \E c \in DOMAIN at : Record(c)
Spec == Init /\ [][Next]_vars
FairSpec == Spec /\ WF_vars(DialAny) /\ WF_vars(RegisterAny)

---------------------------------------------------------------------------
Counts(m) == serves[m] # 0 /\ (CheckFirst => serves[m] = reg.n)

TypeOK ==
  /\ cur \in 0..Len(at) /\ asking \subseteq DOMAIN at
  /\ reg.c \in 0..Len(at) /\ reg.n \in Nat

\* LC-I6. Two machines never both count as holding the computer.
OneHolder == \A a, b \in Machines : Counts(a) /\ Counts(b) => a = b

\* A device that asks the registry is led to the machine that has the computer.
Reached == /\ cur # 0 /\ asking = {} /\ reg.c # 0
           /\ at[reg.c] = at[cur] /\ Counts(at[cur])

\* LC-I6. The later connection wins. When no request is on its way, the
\* registry names the machine that has the computer ...
RightMachine == cur # 0 /\ asking = {} => Reached
\* ... and the very connection.
LaterWins == cur # 0 /\ asking = {} => reg.c = cur

\* LC-I6. The computer never takes a record from a machine it has left.
StaleNeverTaken == ~stale

\* LC-I6. The registry's number only rises.
NumberOnlyRises == [][reg'.n >= reg.n]_reg

\* Quiescence: Reached. When failures stop, devices reach the computer for good.
ComputerIsReached == <>[]Reached
=============================================================================
