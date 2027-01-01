/-!
# The list as a table that other programs open

The list is shared as a file of comma-separated values. Its words come from the model, from parts that somebody else
wrote and from what a person typed, so a field can hold anything: a comma, a quote, a line break, or the start of a
formula that a spreadsheet would run. This file has the writer for fields of any length, with a reader that reads
quoted fields as every spreadsheet does, and proves that what is read is what was meant.

**The meaning**: a field is written so that (1) a reader gets back the field, cleaned of control characters and with one
apostrophe before it where it would otherwise begin as a formula; (2) what the reader gets never begins, after spaces,
with `=`, `+`, `-` or `@`; (3) the apostrophe can be taken off again without loss; and (4) a row is one line.

**Proved**: `read_written` for (1), on rows with any number of fields; `never_a_formula` for (2); `unguard_guard`
for (3); `row_is_one_line` and `no_control_left` for (4). Left alone, a field can begin a formula
(`unguarded_is_a_formula`), and without quotes a comma in a name makes two fields of one (`unquoted_splits`).
-/
namespace Say

/-- A character that draws nothing and can break a line or a field. -/
def isControl (c : Char) : Bool := decide (c.toNat < 32) || decide (c.toNat = 127)

/-- Every control character becomes a space. -/
def clean (text : List Char) : List Char := text.map fun c => if isControl c then ' ' else c

/-- The first character that is not a space. -/
def firstSeen : List Char → Option Char
  | [] => none
  | c :: rest => if c = ' ' then firstSeen rest else some c

/-- What a spreadsheet takes for the start of a formula. -/
def startsFormula (c : Char) : Bool := c = '=' || c = '+' || c = '-' || c = '@'

def needsGuard (text : List Char) : Bool :=
  match firstSeen text with
  | some c => startsFormula c || c = '\''
  | none => false

/-- An apostrophe before a field that would begin as a formula, and before one that begins with an apostrophe, so that
it can be told which fields have one. -/
def guard (text : List Char) : List Char := if needsGuard text then '\'' :: text else text

def unguard : List Char → List Char
  | [] => []
  | c :: rest => if c = '\'' then rest else c :: rest

/-- A quote inside a field is written twice. -/
def escape : List Char → List Char
  | [] => []
  | c :: rest => if c = '"' then '"' :: '"' :: escape rest else c :: escape rest

def quote (text : List Char) : List Char := '"' :: (escape text ++ ['"'])

/-- What a spreadsheet is to show for a field. -/
def shown (text : List Char) : List Char := guard (clean text)

/-- A field as it is written. -/
def field (text : List Char) : List Char := quote (shown text)

def cells : List (List Char) → List Char
  | [] => []
  | [f] => field f
  | f :: g :: rest => field f ++ ',' :: cells (g :: rest)

/-- A row as it is written, with the end of line that the format asks for. -/
def row (fields : List (List Char)) : List Char := cells fields ++ ['\r', '\n']

/-! ## A reader, as spreadsheets read quoted fields -/

/-- What stands inside quotes up to the quote that closes them, and what follows it. `pending` says that the last
character was a quote, which closes the field unless another follows it. -/
def inside (acc : List Char) (pending : Bool) : List Char → Option (List Char × List Char)
  | [] => if pending then some (acc, []) else none
  | c :: rest =>
    if pending then
      if c = '"' then inside (acc ++ ['"']) false rest else some (acc, c :: rest)
    else if c = '"' then inside acc true rest
    else inside (acc ++ [c]) false rest

def readField : List Char → Option (List Char × List Char)
  | [] => none
  | c :: rest => if c = '"' then inside [] false rest else none

/-- The fields of a row up to its end. `fuel` is no less than the number of fields. -/
def readCells : Nat → List Char → Option (List (List Char))
  | 0, _ => none
  | fuel + 1, text =>
    match readField text with
    | none => none
    | some (f, rest) =>
      match rest with
      | [] => none
      | c :: more =>
        if c = ',' then (readCells fuel more).map (f :: ·)
        else if c = '\r' ∧ more = ['\n'] then some [f]
        else none

def readRow (text : List Char) : Option (List (List Char)) := readCells text.length text

/-! ## What is read is what was written -/

theorem inside_escape (text acc rest : List Char) (h : rest.head? ≠ some '"') :
    inside acc false (escape text ++ '"' :: rest) = some (acc ++ text, rest) := by
  induction text generalizing acc with
  | nil =>
    cases rest with
    | nil => simp [escape, inside]
    | cons d more =>
      have : d ≠ '"' := fun e => h (by simp [e])
      simp [escape, inside, this]
  | cons c more ih =>
    by_cases hc : c = '"'
    · subst hc
      simp only [escape, ite_true, List.cons_append, inside, Bool.false_eq_true, ite_false]
      rw [ih]
      simp
    · simp only [escape, hc, ite_false, List.cons_append, inside, Bool.false_eq_true]
      rw [ih]
      simp

/-- A field that was written is read back as what is to be shown, with all that follows it left over. -/
theorem readField_field (text rest : List Char) (h : rest.head? ≠ some '"') :
    readField (field text ++ rest) = some (shown text, rest) := by
  simp only [field, quote, List.cons_append, List.append_assoc, readField, ite_true]
  have := inside_escape (shown text) [] rest h
  simpa using this

theorem readCells_cells (fields : List (List Char)) (hne : fields ≠ []) (fuel : Nat) (hf : fields.length ≤ fuel) :
    readCells fuel (cells fields ++ ['\r', '\n']) = some (fields.map shown) := by
  induction fields generalizing fuel with
  | nil => exact absurd rfl hne
  | cons f rest ih =>
    cases fuel with
    | zero => simp at hf
    | succ fuel =>
      cases rest with
      | nil =>
        simp only [cells, readCells]
        rw [readField_field f ['\r', '\n'] (by decide)]
        simp
      | cons g more =>
        simp only [cells, readCells, List.append_assoc, List.cons_append]
        rw [readField_field f _ (by simp)]
        simp only [ite_true]
        have hlen : (g :: more).length ≤ fuel := by simp at hf ⊢; omega
        rw [ih (by simp) fuel hlen]
        simp

theorem field_length (text : List Char) : 2 ≤ (field text).length := by
  simp [field, quote]

theorem cells_length (fields : List (List Char)) : fields.length ≤ (cells fields).length := by
  match fields with
  | [] => simp [cells]
  | [f] => have := field_length f; simp [cells]; omega
  | f :: g :: rest =>
    have h1 := field_length f
    have h2 := cells_length (g :: rest)
    simp only [cells, List.length_append, List.length_cons] at h2 ⊢
    omega

/-- **A row that was written is read back, field for field, as what is to be shown.** A comma, a quote or anything
else inside a field changes neither the number of fields nor what is in them. -/
theorem read_written (fields : List (List Char)) (hne : fields ≠ []) :
    readRow (row fields) = some (fields.map shown) := by
  unfold readRow row
  apply readCells_cells fields hne
  have := cells_length fields
  simp only [List.length_append, List.length_cons, List.length_nil]
  omega

/-! ## What is shown is no formula, and loses nothing -/

theorem firstSeen_guarded (text : List Char) : firstSeen ('\'' :: text) = some '\'' := by
  simp [firstSeen]

/-- **What a spreadsheet shows for a field never begins as a formula**, also behind spaces. -/
theorem never_a_formula (text : List Char) (c : Char) (h : firstSeen (shown text) = some c) :
    startsFormula c = false := by
  unfold shown guard at h
  split at h
  · rw [firstSeen_guarded] at h
    cases h
    decide
  · rename_i hg
    simp only [needsGuard, h, Bool.or_eq_true, decide_eq_true_eq, not_or] at hg
    simpa using hg.1

/-- **The apostrophe comes off again**: no two fields are written alike. -/
theorem unguard_guard (text : List Char) : unguard (guard text) = text := by
  unfold guard
  split
  · simp [unguard]
  · rename_i hg
    cases text with
    | nil => rfl
    | cons c rest =>
      by_cases hc : c = '\''
      · subst hc
        exact absurd (by simp [needsGuard, firstSeen]) hg
      · simp [unguard, hc]

theorem clean_no_control (text : List Char) : ∀ c ∈ clean text, isControl c = false := by
  intro c hc
  simp only [clean, List.mem_map] at hc
  obtain ⟨d, _, hd⟩ := hc
  by_cases h : isControl d = true
  · simp only [h, ite_true] at hd; subst hd; decide
  · simp only [h] at hd; subst hd; simpa using h

/-- Nothing that breaks a line is left in what is shown. -/
theorem no_control_left (text : List Char) : ∀ c ∈ shown text, isControl c = false := by
  intro c hc
  unfold shown guard at hc
  split at hc
  · rcases List.mem_cons.mp hc with e | hc
    · subst e; decide
    · exact clean_no_control text c hc
  · exact clean_no_control text c hc

theorem escape_no_control (text : List Char) (h : ∀ c ∈ text, isControl c = false) :
    ∀ c ∈ escape text, isControl c = false := by
  induction text with
  | nil => intro c hc; cases hc
  | cons d rest ih =>
    intro c hc
    have hr := ih (fun c hc => h c (List.mem_cons_of_mem _ hc))
    have hd := h d List.mem_cons_self
    unfold escape at hc
    split at hc
    · rename_i hq
      subst hq
      simp only [List.mem_cons] at hc
      rcases hc with e | e | hc
      · subst e; decide
      · subst e; decide
      · exact hr c hc
    · rcases List.mem_cons.mp hc with e | hc
      · subst e; exact hd
      · exact hr c hc

theorem field_no_control (text : List Char) : ∀ c ∈ field text, isControl c = false := by
  intro c hc
  simp only [field, quote, List.mem_cons, List.mem_append, List.mem_nil_iff, or_false] at hc
  rcases hc with e | hc | e
  · subst e; decide
  · exact escape_no_control _ (no_control_left text) c hc
  · subst e; decide

theorem cells_no_control (fields : List (List Char)) : ∀ c ∈ cells fields, isControl c = false := by
  match fields with
  | [] => intro c hc; cases hc
  | [f] => exact field_no_control f
  | f :: g :: rest =>
    intro c hc
    simp only [cells, List.mem_append, List.mem_cons] at hc
    rcases hc with hc | e | hc
    · exact field_no_control f c hc
    · subst e; decide
    · exact cells_no_control (g :: rest) c hc

/-- **A row is one line**: the only line break in it is the one that ends it. -/
theorem row_is_one_line (fields : List (List Char)) :
    ∃ line, row fields = line ++ ['\r', '\n'] ∧ '\n' ∉ line ∧ '\r' ∉ line := by
  refine ⟨cells fields, rfl, ?_, ?_⟩
  · intro h; have := cells_no_control fields _ h; revert this; decide
  · intro h; have := cells_no_control fields _ h; revert this; decide

/-! ## Worked lines, and what a wrong rule would do -/

/-- A name that would run as a formula is written with an apostrophe, inside quotes. -/
theorem formula_is_guarded : field "=HYPERLINK(\"x\")".toList = "\"'=HYPERLINK(\"\"x\"\")\"".toList := by decide

/-- A row with a comma, a quote and a line break in its fields is read back as three fields. -/
theorem awkward_row :
    readRow (row ["Bolt, long".toList, "3\" pipe".toList, "a\nb".toList]) =
      some ["Bolt, long".toList, "3\" pipe".toList, "a b".toList] := by decide

/-- **A mistake that must show**: left as it is, a field begins a formula. -/
theorem unguarded_is_a_formula : (firstSeen (clean "  =1+1".toList)).map startsFormula = some true := by decide

/-- **A mistake that must show**: written without quotes, a comma in a name makes two fields of one. -/
theorem unquoted_splits : ("Bolt, long".toList.splitOn ',').length = 2 := by decide

#print axioms Say.inside_escape
#print axioms Say.readField_field
#print axioms Say.readCells_cells
#print axioms Say.field_length
#print axioms Say.cells_length
#print axioms Say.read_written
#print axioms Say.firstSeen_guarded
#print axioms Say.never_a_formula
#print axioms Say.unguard_guard
#print axioms Say.clean_no_control
#print axioms Say.no_control_left
#print axioms Say.escape_no_control
#print axioms Say.field_no_control
#print axioms Say.cells_no_control
#print axioms Say.row_is_one_line
#print axioms Say.formula_is_guarded
#print axioms Say.awkward_row
#print axioms Say.unguarded_is_a_formula
#print axioms Say.unquoted_splits

end Say
