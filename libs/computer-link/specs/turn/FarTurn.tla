------------------------------ MODULE FarTurn ------------------------------
(***************************************************************************)
(* The turns of Rev0's threads when some are answered on a computer or by  *)
(* the person's own account. README.md beside this file says what holds,   *)
(* what is taken as given and what is left out.                            *)
(*                                                                         *)
(* A thread has a model id, and the id says who answers:                   *)
(*   "tau1", "tau2"     Tau's gateway, paid by Tau credit                  *)
(*   "device"           a model on the device, paid by nobody              *)
(*   "own"              a vendor, paid by the person's account there       *)
(*   "claude", "codex"  an agent program on the computer, paid by the      *)
(*                      person's plan with that vendor                     *)
(* A turn begins with the person's words. Its payer is fixed then. It      *)
(* makes requests and ends by an answer, a failure or a stop. A turn on a  *)
(* computer is one piece of owed work with a clock.                        *)
(*                                                                         *)
(* The relay may drop, delay, repeat and reorder a prompt: `wire` never    *)
(* forgets one, and nothing says that one arrives. Rows of the log and     *)
(* stops only ever grow, so a late one is the same as one read later, and  *)
(* they have no wire of their own.                                         *)
(*                                                                         *)
(* Switches. The first value is the design. Every other value is a mistake *)
(* that the model has to catch. Two of them, marked CHARTER, are what the  *)
(* draft of 2027-01-02 says.                                               *)
(*   Change   "turn":    a new model that asks the same place and has the  *)
(*                       same payer counts from the next request. Any      *)
(*                       other counts from the next turn                   *)
(*            "request": it always counts from the next request, and the   *)
(*                       payer stays. CHARTER (LC-D4 with D805)            *)
(*            "payer":   the same, and the payer changes with it           *)
(*   Unsent   "withdrawn": a prompt that was stopped is not sent after the *)
(*                       stop. The stop answers for it                     *)
(*            "sent":    a returning device sends every unanswered command *)
(*                       again in order, so the prompt goes before its     *)
(*                       stop. CHARTER (LC-D11, LC-I2)                     *)
(*   Limit    "fails":   a plan's limit ends the turn as failed            *)
(*            "tau":     the turn goes on with Tau                         *)
(*   Line     "tau":     only requests that Tau credit pays stand in line  *)
(*            "every":   a turn on a computer stands there too             *)
(*   Away     "own":     a computer that is away holds its own threads     *)
(*            "all":     it holds every thread                             *)
(*   NoCredit "tau":     no credit holds the threads that Tau credit pays  *)
(*            "all":     it holds every thread                             *)
(*            "ends":    it stops what is under way, as a pause does today *)
(*   Heeds    TRUE:      the computer starts no prompt whose stop it has   *)
(*            FALSE:     it starts it                                      *)
(*   Shows    TRUE:      the device shows a stop at once                   *)
(*            FALSE:     only when the computer has confirmed it           *)
(*   Confirms "ended":   the computer confirms when the program has ended  *)
(*            "heard":   as soon as it has the stop                        *)
(*   Clock    "stops":   the clock ends the turn and stops the program     *)
(*            "ends":    it ends the turn on the device only               *)
(*            "none":    there is no clock                                 *)
(*   Deadline TRUE:      a stop without an answer is shown as unconfirmed  *)
(*            FALSE:     the thread waits for the answer for ever          *)
(*   OneRuns  TRUE:      a prompt waits until nothing runs for its thread  *)
(*            FALSE:     it is given at once                               *)
(*   Custody  TRUE:      a connector that starts again first ends what the *)
(*                       one before it left running                        *)
(*            FALSE:     it does not look                                  *)
(*   Late     "shown":   when the clock ended a turn and its row then says *)
(*                       answered, the answer is shown, and nothing starts *)
(*            "dropped": it is dropped, as every late answer is today      *)
(*            "all":     it is shown also over the person's stop           *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Threads,
          First,        \* the model of each thread at first
          Offered,      \* the models that the person may change to
          MaxTurns,     \* how many turns a thread has
          MaxMore,      \* how many requests a turn makes after its first
          MaxChanges,   \* how often the person changes a model
          Credit,       \* how many requests Tau credit pays at first
          MaxTopUps,
          Faults,       \* which of "offline", "tauDown", "signedOut", "away", "restart" happen
          MaxFaults,    \* how many of them
          Change, Unsent, Limit, Line, Away, NoCredit, Heeds, Shows, Confirms, Clock, Deadline, OneRuns, Custody, Late

None == "none"
Tau == {"tau1", "tau2"}
Programs == {"claude", "codex"}
Turns == 1..MaxTurns

\* Who pays for a model, and where it is asked.
Payer(m) == CASE m \in Tau -> "credit" [] m = "device" -> "nobody" [] m = "own" -> "account" [] m = "claude" -> "planClaude" [] OTHER -> "planCodex"
Place(m) == CASE m \in Tau -> "gateway" [] m = "device" -> "device" [] m = "own" -> "vendor" [] OTHER -> "computer"

\* Where the threads start, for the configurations.
Mixed == [t \in Threads |-> CASE t = "a" -> "tau1" [] t = "b" -> "claude" [] OTHER -> "own"]
OnDevice == [t \in Threads |-> CASE t = "a" -> "tau1" [] t = "b" -> "claude" [] OTHER -> "device"]
TwoTau == [t \in Threads |-> CASE t = "a" -> "tau1" [] t = "b" -> "tau2" [] OTHER -> "codex"]
Far == [t \in Threads |-> "claude"]
FarAndTau == [t \in Threads |-> CASE t = "a" -> "claude" [] OTHER -> "tau1"]

VARIABLES
  \* What the device meets.
  online,    \* it has a network
  tauUp,     \* Tau answers, its relay too
  signedIn,  \* the Tau sign-in counts
  credit,    \* how many more requests Tau credit pays
  broke,     \* Tau refused a request for want of credit, and no credit has come since
  \* The threads, on the device's disk.
  model,     \* the model that the person chose
  turn,      \* the number of the newest turn, 0 before the first
  work,      \* that turn is running
  asks,      \* the model that it asks
  payer,     \* who pays for it
  at,        \* where its request is
  more,      \* how many more requests it may make
  end,       \* how the newest turn ended
  stopped,   \* the newest turn that the device has put an end to: by the person's stop or by the clock
  stop,      \* of each turn: whether its stop is "asked", "confirmed" or "unconfirmed"
  \* Between the two.
  wire,      \* the prompts that were ever sent. `late`: sent after the stop
  \* The computer.
  comp,      \* "up", "away", or "starting" after the connector or the machine went down
  log,       \* of each turn, on disk: its row
  halted,    \* on disk: the newest turn whose stop has arrived
  runs,      \* the prompts that a program works on now
  live,      \* how many sessions of each program really exist for each thread
  known,     \* the sessions that the connector knows of: lost when it goes down
  afterStop, \* a program was given a prompt after its stop (kept to compare with)
  changes, topUps, faults

world == <<online, tauUp, signedIn>>
money == <<credit, broke>>
turns == <<turn, work, asks, payer, at, more, end>>
stops == <<stopped, stop>>
far == <<comp, log, halted, runs, live, known, afterStop>>
counts == <<changes, topUps, faults>>
vars == <<world, money, model, turns, stops, wire, far, counts>>

Max(a, b) == IF a > b THEN a ELSE b
IsFar(t) == asks[t] \in Programs

\* A device reaches the computer through Tau's relay, and the relay lets it in only with a grant that the API signed.
Linked == online /\ tauUp /\ signedIn /\ comp = "up"

\* Something that the running turn of a thread on the device needs is missing.
Missing(t) == CASE asks[t] \in Tau -> ~online \/ ~tauUp \/ ~signedIn \/ credit = 0
                [] asks[t] = "own" -> ~online
                [] OTHER -> FALSE

Final == {"answered", "limit", "failed", "stopped"}

Init ==
  /\ online = TRUE /\ tauUp = TRUE /\ signedIn = TRUE
  /\ credit = Credit /\ broke = FALSE
  /\ model = First
  /\ turn = [t \in Threads |-> 0]
  /\ work = [t \in Threads |-> FALSE]
  /\ asks = [t \in Threads |-> None]
  /\ payer = [t \in Threads |-> None]
  /\ at = [t \in Threads |-> None]
  /\ more = [t \in Threads |-> 0]
  /\ end = [t \in Threads |-> None]
  /\ stopped = [t \in Threads |-> 0]
  /\ stop = [t \in Threads |-> [n \in Turns |-> None]]
  /\ wire = {}
  /\ comp = "up"
  /\ log = [t \in Threads |-> [n \in Turns |-> None]]
  /\ halted = [t \in Threads |-> 0]
  /\ runs = [t \in Threads |-> {}]
  /\ live = [t \in Threads |-> [p \in Programs |-> 0]]
  /\ known = [t \in Threads |-> {}]
  /\ afterStop = FALSE
  /\ changes = 0 /\ topUps = 0 /\ faults = 0

\* ------------------------------------------------------------ the person ----

\* They write in a thread at rest. Words for a computer wait while a stop there is not yet confirmed or given up.
Write(t) ==
  /\ ~work[t] /\ turn[t] < MaxTurns
  /\ model[t] \in Programs => \A n \in Turns : stop[t][n] # "asked"
  /\ turn' = [turn EXCEPT ![t] = @ + 1]
  /\ work' = [work EXCEPT ![t] = TRUE]
  /\ asks' = [asks EXCEPT ![t] = model[t]]
  /\ payer' = [payer EXCEPT ![t] = Payer(model[t])]
  /\ at' = [at EXCEPT ![t] = "owed"]
  /\ more' = [more EXCEPT ![t] = IF model[t] \in Programs THEN 0 ELSE MaxMore]
  /\ end' = [end EXCEPT ![t] = None]
  /\ UNCHANGED <<world, money, model, stops, wire, far, counts>>

Choose(t, m) ==
  /\ changes < MaxChanges /\ m # model[t]
  /\ model' = [model EXCEPT ![t] = m]
  /\ changes' = changes + 1
  /\ UNCHANGED <<world, money, turns, stops, wire, far, topUps, faults>>

Rests(t, how) ==
  /\ work' = [work EXCEPT ![t] = FALSE]
  /\ at' = [at EXCEPT ![t] = None]
  /\ end' = [end EXCEPT ![t] = how]

\* The device puts an end to a turn on a computer, and will tell the computer.
Halts(t) ==
  /\ stopped' = [stopped EXCEPT ![t] = turn[t]]
  /\ stop' = [stop EXCEPT ![t][turn[t]] = "asked"]

Stop(t) ==
  /\ work[t] /\ (IsFar(t) => stopped[t] < turn[t])
  /\ IF Shows \/ ~IsFar(t) THEN Rests(t, "stopped") ELSE UNCHANGED <<work, at, end>>
  /\ IF IsFar(t) THEN Halts(t) ELSE UNCHANGED stops
  /\ UNCHANGED <<world, money, model, turn, asks, payer, more, wire, far, counts>>

TopUp ==
  /\ broke /\ topUps < MaxTopUps
  /\ credit' = credit + 1 /\ broke' = FALSE /\ topUps' = topUps + 1
  /\ UNCHANGED <<world, model, turns, stops, wire, far, changes, faults>>

\* ------------------------------------------ requests that the device makes ----

\* The model that the next request of a running turn asks.
Next1(t) ==
  IF Change = "turn" /\ (Place(model[t]) # Place(asks[t]) \/ Payer(model[t]) # Payer(asks[t])) THEN asks[t] ELSE model[t]

\* The mistakes that hold every thread.
Free == (Away = "all" => comp = "up") /\ (NoCredit = "all" => ~broke)

AtTau == {t \in Threads : at[t] = "gateway"}

\* A request goes out. One that Tau is paid for passes the credit line: without credit it waits while another one is out,
\* and when none is, Tau's threads stand still until credit comes.
Ask(t) ==
  /\ work[t] /\ ~IsFar(t) /\ at[t] \in {"owed", "line"} /\ Free
  /\ IF asks[t] \in Tau
       THEN /\ online /\ tauUp /\ signedIn /\ ~broke
            /\ IF credit > 0
                 THEN credit' = credit - 1 /\ at' = [at EXCEPT ![t] = "gateway"] /\ UNCHANGED broke
                 ELSE IF AtTau # {}
                        THEN at[t] = "owed" /\ at' = [at EXCEPT ![t] = "line"] /\ UNCHANGED money
                        ELSE /\ at' = [u \in Threads |-> IF at[u] = "line" THEN "owed" ELSE at[u]]
                             /\ broke' = TRUE /\ UNCHANGED credit
       ELSE /\ asks[t] = "own" => online
            /\ at' = [at EXCEPT ![t] = Place(asks[t])]
            /\ UNCHANGED money
  /\ IF NoCredit = "ends" /\ broke'
       THEN LET cut == {u \in Threads : work[u] /\ IsFar(u)}
            IN /\ stopped' = [u \in Threads |-> IF u \in cut THEN turn[u] ELSE stopped[u]]
               /\ stop' = [u \in Threads |-> IF u \in cut THEN [stop[u] EXCEPT ![turn[u]] = "asked"] ELSE stop[u]]
       ELSE UNCHANGED stops
  /\ UNCHANGED <<world, model, turn, work, asks, payer, more, end, wire, far, counts>>

\* A request is answered. The turn goes on with another one, or ends.
Answer(t) ==
  /\ work[t] /\ at[t] \in {"gateway", "device", "vendor"}
  /\ \/ /\ Rests(t, "answer")
        /\ UNCHANGED <<asks, payer, more>>
     \/ /\ more[t] > 0
        /\ more' = [more EXCEPT ![t] = @ - 1]
        /\ at' = [at EXCEPT ![t] = "owed"]
        /\ asks' = [asks EXCEPT ![t] = Next1(t)]
        /\ payer' = IF Change = "payer" THEN [payer EXCEPT ![t] = Payer(Next1(t))] ELSE payer
        /\ UNCHANGED <<work, end>>
  /\ UNCHANGED <<world, money, model, turn, stops, wire, far, counts>>

\* A request fails for good. (Sending one again is the business of Threads.tla.)
Fail(t) ==
  /\ work[t] /\ at[t] \in {"gateway", "device", "vendor"}
  /\ Rests(t, "failure")
  /\ UNCHANGED <<world, money, model, turn, asks, payer, more, stops, wire, far, counts>>

\* What a limit of the person's own plan does to the turn. With or without a time at which the plan is back: nothing
\* waits for that time, it is only said.
Limited(t) ==
  IF Limit = "fails"
    THEN Rests(t, "failure") /\ UNCHANGED <<asks, payer>>
    ELSE /\ asks' = [asks EXCEPT ![t] = "tau1"]
         /\ payer' = [payer EXCEPT ![t] = "credit"]
         /\ at' = [at EXCEPT ![t] = "owed"]
         /\ UNCHANGED <<work, end>>

AccountLimit(t) ==
  /\ work[t] /\ at[t] = "vendor"
  /\ Limited(t)
  /\ UNCHANGED <<world, money, model, turn, more, stops, wire, far, counts>>

\* ------------------------------------- a turn on a computer, on the device ----

Prompt(t, late) == [t |-> t, n |-> turn[t], p |-> asks[t], late |-> late]

\* The prompt is sent. Sending it again changes nothing, because the wire forgets none.
Send(t) ==
  /\ work[t] /\ IsFar(t) /\ at[t] = "owed" /\ stopped[t] < turn[t] /\ Linked /\ Free
  /\ IF Line = "every"
       THEN at' = [at EXCEPT ![t] = "line"] /\ UNCHANGED wire
       ELSE at' = [at EXCEPT ![t] = "computer"] /\ wire' = wire \cup {Prompt(t, FALSE)}
  /\ UNCHANGED <<world, money, model, turn, work, asks, payer, more, end, stops, far, counts>>

\* The mistake: the prompt is still on the disk without an answer, so it goes out, although the person has stopped it.
SendStopped(t) ==
  /\ Unsent = "sent" /\ IsFar(t) /\ stopped[t] = turn[t] /\ Linked
  /\ halted[t] < turn[t]
  /\ ~\E m \in wire : m.t = t /\ m.n = turn[t]
  /\ wire' = wire \cup {Prompt(t, TRUE)}
  /\ UNCHANGED <<world, money, model, turns, stops, far, counts>>

\* The device reads the row that ends a turn. For a turn at rest the row confirms the stop. Where the clock ended it and
\* the computer had the answer, the answer is shown. What the person stopped stays stopped.
Learn(t, n) ==
  /\ Linked /\ Free /\ log[t][n] \in Final
  /\ LET runsHere == work[t] /\ IsFar(t) /\ n = turn[t]
         waits == stop[t][n] \in {"asked", "unconfirmed"}
     IN /\ runsHere \/ waits
        /\ stop' = IF waits THEN [stop EXCEPT ![t][n] = "confirmed"] ELSE stop
        /\ IF ~runsHere
             THEN /\ end' = IF n = turn[t] /\ log[t][n] = "answered" /\ (Late = "all" \/ (Late = "shown" /\ end[t] = "failure"))
                              THEN [end EXCEPT ![t] = "answer"] ELSE end
                  /\ UNCHANGED <<work, at, asks, payer>>
           ELSE IF log[t][n] = "limit" THEN Limited(t)
           ELSE /\ Rests(t, CASE log[t][n] = "answered" -> "answer" [] log[t][n] = "stopped" -> "stopped" [] OTHER -> "failure")
                /\ UNCHANGED <<asks, payer>>
  /\ UNCHANGED <<world, money, model, turn, more, stopped, wire, far, counts>>

\* The clock of a turn on a computer runs out. It may be at any moment, so the model has no numbers of time.
Expire(t) ==
  /\ Clock # "none" /\ work[t] /\ IsFar(t) /\ stopped[t] < turn[t]
  /\ Rests(t, "failure")
  /\ IF Clock = "stops" THEN Halts(t) ELSE UNCHANGED stops
  /\ UNCHANGED <<world, money, model, turn, asks, payer, more, wire, far, counts>>

\* Nobody answered the stop in time. A confirmation that comes later still counts.
Unconfirmed(t, n) ==
  /\ Deadline /\ stop[t][n] = "asked"
  /\ stop' = [stop EXCEPT ![t][n] = "unconfirmed"]
  /\ UNCHANGED <<world, money, model, turns, stopped, wire, far, counts>>

\* ----------------------------------------------------------- the computer ----

\* A prompt arrives, perhaps late or for the second time. It starts only if its turn has no row, no newer turn has one,
\* no stop for it has arrived, and nothing runs for its thread. Otherwise it waits or is refused. The row is on disk
\* before the program has the prompt.
Start(m) ==
  /\ Linked /\ m \in wire
  /\ \A n \in Turns : n >= m.n => log[m.t][n] = None
  /\ Heeds => halted[m.t] < m.n
  /\ OneRuns => runs[m.t] = {}
  /\ log' = [log EXCEPT ![m.t][m.n] = "started"]
  /\ runs' = [runs EXCEPT ![m.t] = @ \cup {[n |-> m.n, p |-> m.p]}]
  /\ live' = IF m.p \in known[m.t] THEN live ELSE [live EXCEPT ![m.t][m.p] = @ + 1]
  /\ known' = [known EXCEPT ![m.t] = @ \cup {m.p}]
  /\ afterStop' = (afterStop \/ m.late \/ halted[m.t] >= m.n)
  /\ UNCHANGED <<world, money, model, turns, stops, wire, comp, halted, counts>>

\* A stop arrives. It names its turn. Turns up to that one that have no row get one, so their prompts never start.
TakeStop(t) ==
  /\ Linked /\ halted[t] < stopped[t]
  /\ halted' = [halted EXCEPT ![t] = stopped[t]]
  /\ log' = [log EXCEPT ![t] = [n \in Turns |->
       IF n <= stopped[t] /\ Heeds /\ (@[n] = None \/ (@[n] = "started" /\ Confirms = "heard")) THEN "stopped" ELSE @[n]]]
  /\ UNCHANGED <<world, money, model, turns, stops, wire, comp, runs, live, known, afterStop, counts>>

Ends(t, r, row) ==
  /\ comp = "up" /\ r \in runs[t]
  /\ runs' = [runs EXCEPT ![t] = @ \ {r}]
  /\ log' = [log EXCEPT ![t][r.n] = IF @ = "started" THEN row ELSE @]
  /\ UNCHANGED <<world, money, model, turns, stops, wire, comp, halted, live, known, afterStop, counts>>

\* A program works without the device. It answers, or it reaches the plan's limit, or it is signed out or fails.
ProgramAnswers(t, r) == Ends(t, r, "answered")
ProgramLimit(t, r) == Ends(t, r, "limit")
ProgramSignedOut(t, r) == Ends(t, r, "failed")
\* A program that was told to stop ends, or is ended by force.
ProgramStops(t, r) == r.n <= halted[t] /\ Ends(t, r, "stopped")

\* The connector goes down, alone or with the machine. Alone, it may leave its programs running.
Falls ==
  /\ comp' = "starting"
  /\ known' = [t \in Threads |-> {}]
  /\ \/ UNCHANGED <<runs, live>>
     \/ runs' = [t \in Threads |-> {}] /\ live' = [t \in Threads |-> [p \in Programs |-> 0]]

Restart ==
  /\ comp = "up" /\ "restart" \in Faults /\ faults < MaxFaults
  /\ faults' = faults + 1
  /\ Falls
  /\ UNCHANGED <<world, money, model, turns, stops, wire, log, halted, afterStop, changes, topUps>>

\* It is there again. What was started and has no end is unknown: it is written down as failed and never tried again.
Recover ==
  /\ comp = "starting"
  /\ comp' = "up"
  /\ log' = [t \in Threads |-> [n \in Turns |-> IF log[t][n] = "started" THEN "failed" ELSE log[t][n]]]
  /\ IF Custody
       THEN runs' = [t \in Threads |-> {}] /\ live' = [t \in Threads |-> [p \in Programs |-> 0]]
       ELSE UNCHANGED <<runs, live>>
  /\ UNCHANGED <<world, money, model, turns, stops, wire, halted, known, afterStop, counts>>

\* ------------------------------------------------------- what goes wrong ----

\* Tau's requests are void when Tau cannot be reached, and are owed again. A request to the vendor is void without a network.
Voids(places) == at' = [t \in Threads |-> IF at[t] \in places THEN "owed" ELSE at[t]]

Breaks(what, places) ==
  /\ what \in Faults /\ faults < MaxFaults
  /\ faults' = faults + 1
  /\ Voids(places)
  /\ UNCHANGED <<money, model, turn, work, asks, payer, more, end, stops, wire, far, changes, topUps>>

GoesOffline == online /\ online' = FALSE /\ UNCHANGED <<tauUp, signedIn>> /\ Breaks("offline", {"gateway", "line", "vendor"})
TauGoesDown == tauUp /\ tauUp' = FALSE /\ UNCHANGED <<online, signedIn>> /\ Breaks("tauDown", {"gateway", "line"})
SignInEnds == signedIn /\ signedIn' = FALSE /\ UNCHANGED <<online, tauUp>> /\ Breaks("signedOut", {"gateway", "line"})

Mends ==
  /\ \/ ~online /\ online' = TRUE /\ UNCHANGED <<tauUp, signedIn>>
     \/ ~tauUp /\ tauUp' = TRUE /\ UNCHANGED <<online, signedIn>>
     \/ ~signedIn /\ signedIn' = TRUE /\ UNCHANGED <<online, tauUp>>
  /\ UNCHANGED <<money, model, turns, stops, wire, far, counts>>

GoesAway ==
  /\ comp = "up" /\ "away" \in Faults /\ faults < MaxFaults
  /\ comp' = "away" /\ faults' = faults + 1
  /\ UNCHANGED <<world, money, model, turns, stops, wire, log, halted, runs, live, known, afterStop, changes, topUps>>

\* It slept and wakes with everything as it was, or it starts anew. Nothing says that it ever comes back.
ComesBack ==
  /\ comp = "away"
  /\ \/ comp' = "up" /\ UNCHANGED <<runs, live, known>>
     \/ "restart" \in Faults /\ Falls
  /\ UNCHANGED <<world, money, model, turns, stops, wire, log, halted, afterStop, counts>>

\* ---------------------------------------------------------------------------

Device(t) == Ask(t) \/ Send(t) \/ Expire(t) \/ \E n \in Turns : Learn(t, n) \/ Unconfirmed(t, n)
Program(t) == \E r \in runs[t] : ProgramAnswers(t, r) \/ ProgramLimit(t, r) \/ ProgramSignedOut(t, r) \/ ProgramStops(t, r)

Next ==
  \/ \E t \in Threads :
       \/ Write(t) \/ Stop(t) \/ \E m \in Offered : Choose(t, m)
       \/ Device(t) \/ Answer(t) \/ Fail(t) \/ AccountLimit(t) \/ SendStopped(t)
       \/ TakeStop(t) \/ Program(t)
  \/ \E m \in wire : Start(m)
  \/ TopUp \/ GoesOffline \/ TauGoesDown \/ SignInEnds \/ Mends \/ GoesAway \/ ComesBack \/ Restart \/ Recover

Spec == Init /\ [][Next]_vars

\* The device takes the steps it can take, and its two clocks run. A request that is out is answered or fails. A connector
\* that runs takes in a stop, ends a program that was told to stop, and recovers. Nothing is assumed of the person, of a
\* program that was not stopped, of a prompt on the wire, or of anything that is away coming back.
FairSpec ==
  /\ Spec
  /\ \A t \in Threads :
       /\ WF_vars(Ask(t)) /\ WF_vars(Send(t)) /\ WF_vars(Expire(t)) /\ WF_vars(Answer(t) \/ Fail(t))
       /\ \A n \in Turns : WF_vars(Learn(t, n)) /\ WF_vars(Unconfirmed(t, n))
       /\ WF_vars(TakeStop(t)) /\ WF_vars(\E r \in runs[t] : ProgramStops(t, r))
  /\ WF_vars(Recover)

\* ------------------------------------------------------------ what holds ----

TypeOK ==
  /\ online \in BOOLEAN /\ tauUp \in BOOLEAN /\ signedIn \in BOOLEAN /\ broke \in BOOLEAN
  /\ credit \in 0..(Credit + MaxTopUps)
  /\ comp \in {"up", "away", "starting"}
  /\ \A t \in Threads :
       /\ turn[t] \in 0..MaxTurns /\ stopped[t] \in 0..turn[t] /\ halted[t] \in 0..stopped[t]
       /\ at[t] \in {None, "owed", "line", "gateway", "device", "vendor", "computer"}
       /\ work[t] <=> at[t] # None
       /\ end[t] \in {None, "answer", "failure", "stopped"}
       /\ \A n \in Turns : stop[t][n] \in {None, "asked", "confirmed", "unconfirmed"} /\ log[t][n] \in {None, "started"} \cup Final

\* LC-I22. A turn keeps the payer it began with.
OnePayer == [][\A t \in Threads : turn[t] > 0 /\ turn'[t] = turn[t] => payer'[t] = payer[t]]_vars

\* LC-I23, the one way round: only what Tau credit pays stands in the credit line or is at Tau's gateway.
OnlyCreditReachesTau == \A t \in Threads : at[t] \in {"line", "gateway"} => payer[t] = "credit"
\* LC-I23, the other way round: what Tau credit pays is asked nowhere else, and every other payer pays for its own.
EachPayerItsOwn == \A t \in Threads : at[t] \in {"gateway", "device", "vendor", "computer"} => at[t] = Place(asks[t]) /\ payer[t] = Payer(asks[t])

\* LC-I24. A thread is moved to Tau only by the person's own choice of a model of Tau's.
NothingFallsBackToTau ==
  [][\A t \in Threads :
       /\ model'[t] # model[t] => changes' = changes + 1
       /\ asks'[t] \in Tau /\ asks[t] \notin Tau => model[t] \in Tau]_vars

\* LC-I27. While a computer is away, a turn that does not run there can take its next step, unless it misses something
\* of its own.
AwayHoldsOnlyItsOwn ==
  comp # "up" => \A t \in Threads : work[t] /\ ~IsFar(t) /\ at[t] = "owed" /\ ~Missing(t) => ENABLED Ask(t)

\* LC-I27, the other way round. Whatever Tau refuses or cannot do, a turn that Tau does not pay can take its next step. A
\* turn on a computer needs the link for that, and the link needs Tau's relay and the Tau sign-in. It never needs credit.
TausPausesHoldOnlyTaus ==
  \A t \in Threads : work[t] /\ asks[t] \notin Tau =>
    /\ ~IsFar(t) /\ at[t] = "owed" /\ ~Missing(t) => ENABLED Ask(t)
    /\ IsFar(t) /\ Linked /\ at[t] = "owed" => ENABLED Send(t)
    /\ IsFar(t) /\ Linked /\ log[t][turn[t]] \in Final => ENABLED Learn(t, turn[t])

\* The same as a step: when one of these begins or ends, no turn that Tau does not pay is ended, and no program is stopped.
NoPauseEndsOthers ==
  [][(tauUp' # tauUp \/ signedIn' # signedIn \/ online' # online \/ broke' # broke) =>
       \A t \in Threads : asks[t] \notin Tau => UNCHANGED <<work[t], stopped[t], runs[t]>>]_vars

\* LC-I28. A turn that was stopped is shown at rest at once.
StopShowsAtOnce == \A t \in Threads : turn[t] > 0 /\ stopped[t] = turn[t] => ~work[t]
\* LC-I28. No program is given a prompt that was sent after its stop, or whose stop the computer has.
NoPromptAfterStop == ~afterStop
\* LC-I28. What is shown as confirmed has ended.
ConfirmedHasEnded == \A t \in Threads, n \in Turns : stop[t][n] = "confirmed" => \A r \in runs[t] : r.n # n
\* LC-I26, LC-I28. A turn at rest never works again, and one that the person stopped stays stopped.
RestIsFinal ==
  [][\A t \in Threads : turn'[t] = turn[t] /\ turn[t] > 0 /\ ~work[t] =>
       ~work'[t] /\ (end[t] = "stopped" => end'[t] = "stopped")]_vars
\* LC-D11. The computer's log is the truth: once the device has read there that a turn was answered, it does not show it
\* as failed.
LogIsTheTruth == \A t \in Threads : end[t] = "failure" /\ turn[t] > 0 => ~(log[t][turn[t]] = "answered" /\ stop[t][turn[t]] = "confirmed")

\* LC-I30. The name is that of AcpSessions.tla. The key is a thread and a program.
OneSessionPerKey == \A t \in Threads, p \in Programs : live[t][p] <= 1
\* LC-I30. A thread has at most one prompt at work, whichever program has it.
OnePromptAtATime == \A t \in Threads : Cardinality(runs[t]) <= 1

\* ---- in time ----

\* Quiescence of this model: no turn is running.
Quiescent == \A t \in Threads : ~work[t]
\* LC-I26. Every turn on a computer comes to rest, also when the computer never returns. Quiescence: Quiescent, for the thread.
FarTurnsRest == \A t \in Threads : (work[t] /\ IsFar(t)) ~> ~work[t]
\* LC-I27. Every other turn comes to rest too, or misses something of its own. Quiescence: Quiescent, for the thread.
OthersRest == \A t \in Threads : (work[t] /\ ~IsFar(t)) ~> (~work[t] \/ Missing(t))
\* LC-I28. A stop is confirmed or shown as not confirmed. Quiescence: no stop is "asked".
StopSettles == \A t \in Threads, n \in Turns : (stop[t][n] = "asked") ~> (stop[t][n] # "asked")
\* LC-I26, LC-I28. If the computer can be reached for good, no program goes on with a turn that is at rest on the device.
\* Quiescence: nothing runs for a turn at rest.
Forgotten(t) == \E r \in runs[t] : r.n < turn[t] \/ ~work[t]
NothingRunsForgotten == <>[]Linked => \A t \in Threads : Forgotten(t) ~> ~Forgotten(t)
=============================================================================
