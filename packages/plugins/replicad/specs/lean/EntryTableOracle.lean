import EntryTable

/-!
Oracle for `EntryTable`: replays a trace and prints what the model decides. `entry-table.differential.test.ts` writes
the traces and compares the TypeScript with these goldens.

Commands:
- `T <name> <window> <cap> <limit>` starts a case: how many builds an unused entry survives, the most entries and the
  most bytes. Prints `T <name>`.
- `U <key>` uses an entry, `A <key> <cost> <parent> …` admits one, `D` ends a delivered build, `R` relieves pressure,
  `Y <bytes>` gives up what only holders keep.
- `H <key> …` holds the answers the table has for these keys, as the next build; `X <build>` drops one.
  Each of these prints the table, least recently used first: `E <key>:<id> …`.
- `Q <build> <key>` prints `Q <id>`, what a replay of that build gets for the key; `-` is nothing.
- `S <recipe>:<token> … | <token>@<occurrence> …` prints `S <recipe>:<token> …`, the lineages a sweep leaves.
-/
open EntryTable

structure St where
  window : Nat := 0
  cap : Nat := 0
  limit : Nat := 0
  table : Table := {}
  builds : List Answers := []

def over (st : St) (l : List Entry) : Bool :=
  decide (st.cap < l.length) || decide (st.limit < (l.map (·.cost)).sum)

def tableLine (t : Table) : String :=
  " ".intercalate ("E" :: t.entries.map fun e => s!"{e.key}:{e.id}")

def apply (st : St) (ev : Event) : St × List String :=
  let table := step st.window (over st) st.table ev
  ({ st with table }, [tableLine table])

def pair (mark : String) (s : String) : Nat × Nat :=
  match s.splitOn mark with
  | [a, b] => (a.toNat!, b.toNat!)
  | _ => (0, 0)

def runLine (st : St) (line : String) : St × List String :=
  match (line.splitOn " ").filter (· ≠ "") with
  | [] => (st, [])
  | ["T", name, window, cap, limit] =>
    ({ window := window.toNat!, cap := cap.toNat!, limit := limit.toNat! }, [s!"T {name}"])
  | ["U", key] => apply st (.use key.toNat!)
  | "A" :: key :: cost :: parents => apply st (.admit key.toNat! cost.toNat! (parents.map (·.toNat!)))
  | ["D"] => apply st .decay
  | ["R"] => apply st .relieve
  | ["Y", target] => apply st (.spare target.toNat!)
  | "H" :: keys =>
    let answers := answersOf st.table (keys.map (·.toNat!))
    apply { st with builds := st.builds ++ [answers] } (.hold answers)
  | ["X", build] => apply st (.drop (st.builds.getD build.toNat! []))
  | ["Q", build, key] =>
    (st, [s!"Q {match ask st.table (st.builds.getD build.toNat! []) key.toNat! with | none => "-" | some id => toString id}"])
  | "S" :: rest =>
    let lineages := (rest.takeWhile (· ≠ "|")).map (pair ":")
    let named := ((rest.dropWhile (· ≠ "|")).drop 1).map (pair "@")
    (st, [" ".intercalate ("S" :: (sweep named lineages).map fun (r, t) => s!"{r}:{t}")])
  | _ => (st, [s!"? {line}"])

def main (args : List String) : IO Unit := do
  let lines ← IO.FS.lines (args.headD "trace.txt")
  let stdout ← IO.getStdout
  let mut st : St := {}
  for line in lines do
    let (st', out) := runLine st line
    st := st'
    for o in out do
      stdout.putStrLn o
