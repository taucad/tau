------------------------------- MODULE DeviceLink -------------------------------
(* The link between Rev0 and one board. What it says in words is in README.md beside it.

   The link loses, repeats and delays frames, and keeps every frame for ever, so an old one can come again. The board can
   lose power at any step. A stranger cannot make a frame of a session without the board's key, which is the one assumption
   about the cipher; such a frame is left out.

   Each knob is a rule of the design. Turned the wrong way it must break one property (a witness in expected.json):
     Echo = FALSE            a frame need not answer the board's newest tick              -> StopsSoon
     Once = FALSE            the board takes a counter more than once                     -> ArmsAreTaps
     Wrapping = TRUE         counters are compared round the clock, not as plain numbers  -> ArmsAreTaps
     Named = FALSE           the board arms without holding the frame's sum against its
                             program                                                      -> ArmedForItsProgram
     WriteWhileArmed = TRUE  a program is taken while the board is armed                  -> ArmedForItsProgram
     Heard = FALSE           the app asks and beats without having heard that the board
                             holds the open circuit's program                             -> StopsInOneLease

   One step of the app's code is one or two steps here: hearing a tick, and what it says to it. A frame that moves a slider
   and a piece of a program are not here: neither changes what the board is at but for its newest counter, which only makes
   older frames worthless, and Kani proves that. *)
EXTENDS Naturals, Sequences

CONSTANTS MaxLease,      \* ticks a board goes on without hearing from the app
          MaxSession,    \* how many sessions (starts of the board and new links) a run of the model has
          MaxBeat,       \* how many ticks the board sends in one session
          MaxN,          \* how many frames the app may send in one session; it ends a session before its counter is used up
          MaxAllow,      \* how many times the person taps "Let it move" in a run of the model
          Echo, Once, Wrapping, Named, WriteWhileArmed, Heard

Progs == {"p", "q"}      \* two programs that a circuit may have, before and after an edit

VARIABLES mode,       \* "idle", "armed" or "safe" (stopped by itself)
          session,    \* a number that is new at every start of the board and at every new link
          beat,       \* the board's clock in this session, sent out with every tick
          lease,      \* ticks left before the board stops by itself
          moving,     \* the board gives pulses to what it drives
          last,       \* the newest counter of the app that the board has taken in this session
          armedFor,   \* the program named by the frame that armed the board
          prog,       \* the program that the board holds in memory, or "none"
          said,       \* for every tick of this session, the program and the mode that it named
          linked,     \* the session the app has proved itself to, or 0
          open,       \* the program of the circuit that is open in the app, whose checks the app has
          told,       \* what the newest tick heard on this link named, <<"none", "idle">> before one
          allowed,    \* the person has said, for this link, that the board may move things
          asked,      \* the app has sent its one "arm" for this tap
          n,          \* the app's counter of frames in this session
          seen,       \* the newest tick the app has heard, or 0
          air,        \* every frame ever sent
          since,      \* history: ticks the board has moved on without a word for the program that it moves by
          arms,       \* history: how often the board went from idle to armed
          allows      \* history: how often the person tapped

board == <<mode, session, beat, lease, moving, last, armedFor, prog, said>>
app   == <<linked, open, told, allowed, asked, n, seen>>
hist  == <<since, arms, allows>>
vars  == <<board, app, air, hist>>

Other(x) == IF x = "p" THEN "q" ELSE "p"

Init ==
  /\ mode = "idle" /\ session = 1 /\ beat = 0 /\ lease = 0 /\ moving = FALSE /\ last = 0 /\ armedFor = "p"
  /\ prog = "none" /\ said = <<>>
  /\ linked = 0 /\ open = "p" /\ told = <<"none", "idle">> /\ allowed = FALSE /\ asked = FALSE /\ n = 0 /\ seen = 0
  /\ air = {} /\ since = 0 /\ arms = 0 /\ allows = 0

(* ---- The person and the app *)

Connect ==          \* the app proves itself; the board takes a new session and is quiet
  /\ session < MaxSession
  /\ session' = session + 1 /\ linked' = session + 1 /\ mode' = "idle" /\ lease' = 0 /\ moving' = FALSE /\ last' = 0
  /\ prog' = "none" /\ beat' = 0 /\ said' = <<>> /\ told' = <<"none", "idle">>
  /\ allowed' = FALSE /\ asked' = FALSE /\ n' = 0 /\ seen' = 0 /\ since' = 0
  /\ UNCHANGED <<armedFor, open, air, arms, allows>>

Allow ==            \* a tap by the person, and nothing else, sets this. It is a word for the open circuit alone
  /\ linked # 0 /\ ~allowed /\ allows < MaxAllow
  /\ allowed' = TRUE /\ asked' = FALSE /\ allows' = allows + 1
  /\ since' = IF armedFor = open THEN 0 ELSE since
  /\ UNCHANGED <<board, linked, open, told, n, seen, air, arms>>

Frame(k, e, p) == [kind |-> k, of |-> linked, n |-> n + 1, e |-> e, p |-> p]

Edit ==             \* the open circuit is edited: its program is another one, and the person's word is gone with it
  /\ open' = Other(open) /\ allowed' = FALSE
  /\ IF allowed /\ n < MaxN
       THEN n' = n + 1 /\ air' = air \cup {Frame("stop", 0, "p")}
       ELSE UNCHANGED <<n, air>>
  /\ UNCHANGED <<board, linked, told, asked, seen, hist>>

TakeBack ==         \* the person stops, the app leaves the screen, or a rule no longer passes
  /\ allowed /\ n < MaxN
  /\ allowed' = FALSE /\ n' = n + 1 /\ air' = air \cup {Frame("stop", 0, "p")}
  /\ UNCHANGED <<board, linked, open, told, asked, seen, hist>>

StopAgain ==        \* a tick says that the board is not idle while it has no word, or before it is asked to move
  /\ linked # 0 /\ told[2] # "idle" /\ (~allowed \/ ~asked) /\ n < MaxN
  /\ n' = n + 1 /\ air' = air \cup {Frame("stop", 0, "p")}
  /\ UNCHANGED <<board, linked, open, told, allowed, asked, seen, hist>>

Drop ==
  /\ linked # 0 /\ linked' = 0 /\ allowed' = FALSE
  /\ UNCHANGED <<board, open, told, asked, n, seen, air, hist>>

Agrees == ~Heard \/ told[1] = open

AskToMove ==        \* one "arm" for each tap, naming the program whose checks the app holds
  /\ allowed /\ ~asked /\ n < MaxN /\ Agrees
  /\ asked' = TRUE /\ n' = n + 1 /\ air' = air \cup {Frame("arm", seen, open)}
  /\ UNCHANGED <<board, linked, open, told, allowed, seen, hist>>

Heart ==
  /\ allowed /\ asked /\ n < MaxN /\ Agrees
  /\ n' = n + 1 /\ air' = air \cup {Frame("beat", seen, "p")}
  /\ UNCHANGED <<board, linked, open, told, allowed, asked, seen, hist>>

Hear ==             \* the app hears one of the board's ticks, perhaps an old one, and only of the session it is linked to
  /\ linked = session
  /\ \E k \in (seen + 1)..beat : seen' = k /\ told' = said[k]
  /\ UNCHANGED <<board, linked, open, allowed, asked, n, air, hist>>

(* ---- The board *)

Newer(k) == IF Wrapping
              THEN ((k + (MaxN + 1) - last) % (MaxN + 1)) \in 1..((MaxN + 1) \div 2)
              ELSE k > last
Fresh(m) == m.of = session /\ (~Once \/ Newer(m.n)) /\ (~Echo \/ m.e = beat)

CanArm(m)  == m.kind = "arm" /\ Fresh(m) /\ mode = "idle" /\ prog # "none" /\ (~Named \/ m.p = prog)
CanBeat(m) == m.kind = "beat" /\ Fresh(m) /\ mode = "armed"
CanStop(m) == m.kind = "stop" /\ m.of = session

TakeArm ==
  \E m \in air :
    /\ CanArm(m)
    /\ mode' = "armed" /\ lease' = MaxLease /\ moving' = TRUE /\ last' = m.n /\ armedFor' = m.p
    /\ arms' = arms + 1
    /\ UNCHANGED <<session, beat, prog, said, app, air, since, allows>>

TakeBeat ==
  \E m \in air :
    /\ CanBeat(m)
    /\ lease' = MaxLease /\ last' = m.n
    /\ UNCHANGED <<mode, session, beat, moving, armedFor, prog, said, app, air, hist>>

TakeStop ==         \* a stop of the session is always taken, new or old: it can only stop
  \E m \in air :
    /\ CanStop(m)
    /\ mode' = "idle" /\ lease' = 0 /\ moving' = FALSE /\ since' = 0
    /\ last' = IF m.n > last THEN m.n ELSE last
    /\ UNCHANGED <<session, beat, armedFor, prog, said, app, air, arms, allows>>

Quiet ==            \* the radio says that the link is gone
  /\ mode' = "idle" /\ lease' = 0 /\ moving' = FALSE /\ since' = 0
  /\ UNCHANGED <<session, beat, last, armedFor, prog, said, app, air, arms, allows>>

HasWord == allowed /\ armedFor = open

Tick ==
  /\ beat < MaxBeat /\ beat' = beat + 1
  /\ IF mode = "armed"
       THEN IF lease = 0
              THEN mode' = "safe" /\ moving' = FALSE /\ lease' = 0 /\ since' = 0
              ELSE mode' = mode /\ moving' = moving /\ lease' = lease - 1
                   /\ since' = IF HasWord THEN 0 ELSE since + 1
       ELSE UNCHANGED <<mode, moving, lease, since>>
  /\ said' = Append(said, <<prog, mode'>>)
  /\ UNCHANGED <<session, last, armedFor, prog, app, air, arms, allows>>

PowerLoss ==        \* at any step. The board forgets its program
  /\ session < MaxSession
  /\ session' = session + 1 /\ mode' = "idle" /\ lease' = 0 /\ moving' = FALSE /\ last' = 0 /\ since' = 0
  /\ prog' = "none" /\ beat' = 0 /\ said' = <<>>
  /\ UNCHANGED <<armedFor, app, air, arms, allows>>

(* ---- A program: sent on this link, with its proof and its sum, and held in memory. Its pieces are not modelled one by
   one. The first piece makes the board forget what it held, and a program whose sum is wrong is not taken, which is Kani's
   to prove of the taker. *)

TakeProgram ==
  /\ linked = session /\ (WriteWhileArmed \/ mode = "idle")
  /\ prog' \in {open, "none"}
  /\ UNCHANGED <<mode, session, beat, lease, moving, last, armedFor, said, app, air, hist>>

Next == Connect \/ Allow \/ TakeBack \/ StopAgain \/ Drop \/ AskToMove \/ Heart \/ Hear
        \/ TakeArm \/ TakeBeat \/ TakeStop \/ Quiet \/ Tick \/ PowerLoss \/ TakeProgram \/ Edit

Spec == Init /\ [][Next]_vars

(* ---- What must always hold *)

TypeOK ==
  /\ mode \in {"idle", "armed", "safe"} /\ session \in 1..MaxSession /\ beat \in 0..MaxBeat
  /\ lease \in 0..MaxLease /\ moving \in BOOLEAN /\ last \in 0..MaxN /\ armedFor \in Progs
  /\ prog \in Progs \cup {"none"} /\ DOMAIN said = 1..beat
  /\ linked \in 0..MaxSession /\ open \in Progs /\ told \in (Progs \cup {"none"}) \X {"idle", "armed", "safe"}
  /\ allowed \in BOOLEAN /\ asked \in BOOLEAN
  /\ n \in 0..MaxN /\ seen \in 0..MaxBeat /\ since \in 0..MaxBeat
  /\ arms \in 0..(MaxN * MaxSession) /\ allows \in 0..MaxAllow

\* ELC-I9. Nothing moves but on an armed board, and the board is armed no more often than the person tapped: no frame arms
\* twice, and none arms after a stop that came later.
MovesOnlyArmed == moving => mode = "armed"
ArmsAreTaps == arms <= allows

\* ELC-I10. A board that moves for a program without the person's word for that program stops within two leases and a tick.
\* The word is gone when it is taken back, and also when the circuit was edited and the person's new word is for the edited one.
StopsSoon == since <= 2 * MaxLease + 1
\* The same, as short as it is: after the word is gone the lease that runs is the last one.
StopsInOneLease == since <= MaxLease

\* ELC-I14, the board's half, and what is left of ELC-I11. An armed board holds the program that the arming frame named, and
\* that program does not change while it is armed.
ArmedForItsProgram == mode = "armed" => prog = armedFor

(* ---- What the proofs of the code replay: the shortest runs to four places, each with all that the board has to refuse on
   the way. TLC says at every state which frames can be taken, so the guards are not written a second time. *)

Shown == [
  mode |-> mode, session |-> session, beat |-> beat, lease |-> lease, last |-> last, prog |-> prog, armedFor |-> armedFor,
  linked |-> linked, air |-> air,
  can |-> {m \in air : CanArm(m) \/ CanBeat(m) \/ CanStop(m)}]

\* After the radio says that the link is gone the code takes no frame before a new link, and the model still could. So the runs
\* that are replayed do without.
LinkStays == ~Quiet
Kept(k, s) == \E m \in air : m.kind = k /\ m.of = s
NoStopByItself == ~(mode = "safe" /\ last = 2 /\ Kept("beat", 2))
NoSecondArm == ~(mode = "armed" /\ arms = 2 /\ last > 3 /\ session = 2)
NoArmOnANewLink == ~(mode = "armed" /\ arms = 2 /\ session = 3 /\ Kept("beat", 2))
NoArmForAnotherProgram ==
  ~(mode = "armed" /\ arms = 2 /\ session = 2 /\ \E a, b \in air : a.kind = "arm" /\ b.kind = "arm" /\ a.p # b.p)

=================================================================================
