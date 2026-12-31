import Datasheet
/-!
# Pins, the lock file and what a build may read

A project names each package it brought by a pin: a hash of the package's files. The pin is the hash of a listing, one
line for each file and each need, in a fixed order. This file proves that the listing depends on the set of files and on
nothing else (`listing_reordered`, `listing_tells_files`), that its text tells its lines (`text_tells_lines`), that a
name holds nothing a path reads otherwise (`alphabet_plain`, `place_unique`), that what a build takes for a name is in the project and has the pin the
lock file gives (`resolve_sound`), that nothing done to another name changes it (`resolve_other`), and that a project
whose lock file is closed never reaches for a package it does not hold (`closed_whole_reaches_inside`).

The hash is a function that is not looked into. That two different listings do not share a hash is an assumption about
SHA-256, named where it is used (`resolve_is_what_was_pinned`); it is not proved and cannot be.
-/
namespace Warehouse

/-! ## The listing -/

section Listing
variable {α : Type} (le : α → α → Bool)

/-- Two lists in the same order that hold the same things are the same list. -/
theorem eq_of_perm_sorted (anti : ∀ a b, le a b = true → le b a = true → a = b) :
    ∀ (l₁ l₂ : List α), l₁.Perm l₂ → l₁.Pairwise (fun a b => le a b = true) → l₂.Pairwise (fun a b => le a b = true) →
      l₁ = l₂
  | [], l₂, h, _, _ => (List.nil_perm.mp h).symm
  | a :: l₁, [], h, _, _ => absurd (List.perm_nil.mp h) (by simp)
  | a :: l₁, b :: l₂, h, h₁, h₂ => by
    have hab : a = b := by
      have ha : a ∈ b :: l₂ := h.mem_iff.mp List.mem_cons_self
      have hb : b ∈ a :: l₁ := h.mem_iff.mpr List.mem_cons_self
      rcases List.mem_cons.mp ha with e | ha'
      · exact e
      · rcases List.mem_cons.mp hb with e | hb'
        · exact e.symm
        · exact anti a b ((List.pairwise_cons.mp h₁).1 b hb') ((List.pairwise_cons.mp h₂).1 a ha')
    subst hab
    rw [eq_of_perm_sorted anti l₁ l₂ (List.Perm.cons_inv h) (List.pairwise_cons.mp h₁).2 (List.pairwise_cons.mp h₂).2]

/-- The listing of a package: one line for each file, in the order `le`. -/
def listing (lines : List α) : List α := lines.mergeSort le

variable (trans : ∀ a b c, le a b = true → le b c = true → le a c = true) (total : ∀ a b, (le a b || le b a) = true)
  (anti : ∀ a b, le a b = true → le b a = true → a = b)
include trans total anti

/-- **The order in which files are read does not change the listing**, and so not the pin. -/
theorem listing_reordered {x y : List α} (h : x.Perm y) : listing le x = listing le y :=
  eq_of_perm_sorted le anti _ _ (((List.mergeSort_perm x le).trans h).trans (List.mergeSort_perm y le).symm)
    (List.pairwise_mergeSort trans total x) (List.pairwise_mergeSort trans total y)

omit trans total anti in
/-- **Equal listings are of the same files**: the listing leaves nothing out. -/
theorem listing_tells_files {x y : List α} (h : listing le x = listing le y) : x.Perm y := by
  have hx := List.mergeSort_perm x le
  have hy := List.mergeSort_perm y le
  unfold listing at h
  rw [h] at hx
  exact hx.symm.trans hy

end Listing

/-! ## The lock file and the copies a project holds -/

/-- One line of the lock file: a package, its pin, and the packages it needs with their pins. -/
structure Locked where
  name : String
  pin : Nat
  needs : List (String × Nat)
deriving Repr

section Resolve
variable {Content : Type} (hash : Content → Nat)

/-- The lock file's line for a name. -/
def locked (lock : List Locked) (name : String) : Option Locked := lock.find? (fun e => e.name == name)

/-- **What a build takes for a name**: the copy the project holds, if the lock file names it and the copy has the pin.
The library is not an argument: a build cannot read it. -/
def resolve (lock : List Locked) (store : String → Option Content) (name : String) : Option Content :=
  match locked lock name, store name with
  | some e, some c => if hash c = e.pin then some c else none
  | _, _ => none

/-- Whatever is on the disc, what a build takes for a name is held by the project under that name and has the pin that
the lock file gives. A copy that was changed is not taken. -/
theorem resolve_sound (lock : List Locked) (store : String → Option Content) (name : String) (c : Content)
    (h : resolve hash lock store name = some c) :
    store name = some c ∧ ∃ e ∈ lock, e.name = name ∧ hash c = e.pin := by
  unfold resolve at h
  cases hl : locked lock name with
  | none => simp [hl] at h
  | some e =>
    cases hs : store name with
    | none => simp [hl, hs] at h
    | some c' =>
      simp only [hl, hs] at h
      by_cases hp : hash c' = e.pin
      · simp only [hp, ite_true, Option.some.injEq] at h
        subst h
        unfold locked at hl
        exact ⟨rfl, e, List.mem_of_find?_eq_some hl, by simpa using List.find?_some hl, hp⟩
      · simp [hp] at h

/-- A lock file has one line for a name. -/
theorem one_line_for_a_name (lock : List Locked) (hd : lock.Pairwise (fun a b => a.name ≠ b.name)) {e e' : Locked}
    (he' : e' ∈ lock) (he : e ∈ lock) (hname : e'.name = e.name) : e' = e := by
  induction lock with
  | nil => cases he
  | cons a rest ih =>
    have ⟨hfirst, hrest⟩ := List.pairwise_cons.mp hd
    rcases List.mem_cons.mp he with h1 | h1 <;> rcases List.mem_cons.mp he' with h2 | h2
    · rw [h1, h2]
    · exact absurd (h1 ▸ hname).symm (hfirst e' h2)
    · exact absurd (h2 ▸ hname) (hfirst e h1)
    · exact ih hrest h2 h1

/-- Assuming that no two contents share a hash, what a build takes is the very content that was pinned. -/
theorem resolve_is_what_was_pinned (collisionFree : ∀ a b, hash a = hash b → a = b) (lock : List Locked)
    (hd : lock.Pairwise (fun a b => a.name ≠ b.name)) (store : String → Option Content) (e : Locked) (he : e ∈ lock)
    (pinned : Content) (hp : hash pinned = e.pin) (c : Content) (h : resolve hash lock store e.name = some c) :
    c = pinned := by
  obtain ⟨_, e', he', hname, hpin⟩ := resolve_sound hash lock store e.name c h
  have : e' = e := one_line_for_a_name lock hd he' he hname
  rw [this] at hpin
  exact collisionFree _ _ (hpin.trans hp.symm)

/-- **Bringing, updating or spoiling another package changes nothing for this one.** -/
theorem resolve_other (lock : List Locked) (store store' : String → Option Content) (name : String)
    (h : store' name = store name) : resolve hash lock store' name = resolve hash lock store name := by
  unfold resolve
  rw [h]

/-- The lock file is closed: whatever a locked package needs is locked too, at the pin it needs. -/
def Closed (lock : List Locked) : Prop :=
  ∀ e ∈ lock, ∀ n p, (n, p) ∈ e.needs → ∃ e' ∈ lock, e'.name = n ∧ e'.pin = p

/-- The check for it, as the program has it. -/
def closed (lock : List Locked) : Bool :=
  lock.all fun e => e.needs.all fun (n, p) => lock.any fun e' => e'.name == n && e'.pin == p

theorem closed_iff (lock : List Locked) : closed lock = true ↔ Closed lock := by
  unfold closed Closed
  simp only [List.all_eq_true, List.any_eq_true, Bool.and_eq_true, beq_iff_eq]
  constructor
  · intro h e he n p hm
    exact h e he (n, p) hm
  · rintro h e he ⟨n, p⟩ hm
    exact h e he n p hm

/-- Every package of the lock file is held with its pin. -/
def Whole (lock : List Locked) (store : String → Option Content) : Prop :=
  ∀ e ∈ lock, ∃ c, store e.name = some c ∧ hash c = e.pin

/-- **In a project that is closed and whole, a build that follows any need of any package finds it in the project, with
the pin that was needed.** It never has to reach outside: not to the library, not to the network. -/
theorem closed_whole_reaches_inside (lock : List Locked) (hd : lock.Pairwise (fun a b => a.name ≠ b.name))
    (store : String → Option Content) (hc : Closed lock) (hw : Whole hash lock store) (e : Locked) (he : e ∈ lock)
    (n : String) (p : Nat) (hn : (n, p) ∈ e.needs) : ∃ c, resolve hash lock store n = some c ∧ hash c = p := by
  obtain ⟨e', he', hname, hpin⟩ := hc e he n p hn
  obtain ⟨c, hs, hh⟩ := hw e' he'
  refine ⟨c, ?_, hh.trans hpin⟩
  have hl : locked lock n = some e' := by
    subst hname
    unfold locked
    clear hc hw he hn hs
    induction lock with
    | nil => cases he'
    | cons a rest ih =>
      rw [List.find?_cons]
      have ⟨hfirst, hrest⟩ := List.pairwise_cons.mp hd
      rcases List.mem_cons.mp he' with h1 | h1
      · simp [h1]
      · have : (a.name == e'.name) = false := by simpa using hfirst e' h1
        rw [this]
        exact ih hrest h1
  unfold resolve
  rw [hname] at hs
  simp [hl, hs, hh]

end Resolve

/-! ## The text of the listing, and names

The pin is the SHA-256 of a text: one line for each file, `<64 hex digits of the file's hash>`, two spaces, the file's
name and a line feed; and one line of the same form for each package this one needs, with that package's pin and
`@<library>/<part>` as the name. So a pin names a package together with everything it needs. Here text is a list of
characters. -/

def lineText (l : List Char × List Char) : List Char := l.1 ++ ' ' :: ' ' :: (l.2 ++ ['\n'])

def listingText : List (List Char × List Char) → List Char
  | [] => []
  | l :: rest => lineText l ++ listingText rest

theorem split_unique {c : Char} : ∀ {a b x y : List Char}, c ∉ a → c ∉ b → a ++ c :: x = b ++ c :: y → a = b ∧ x = y
  | [], [], _, _, _, _, h => by simpa using h
  | [], d :: b, _, _, _, hb, h => by
    simp only [List.nil_append, List.cons_append, List.cons.injEq] at h
    exact absurd (h.1 ▸ List.mem_cons_self) hb
  | d :: a, [], _, _, ha, _, h => by
    simp only [List.nil_append, List.cons_append, List.cons.injEq] at h
    exact absurd (h.1 ▸ List.mem_cons_self) ha
  | d :: a, e :: b, _, _, ha, hb, h => by
    simp only [List.cons_append, List.cons.injEq] at h
    have := split_unique (fun m => ha (List.mem_cons_of_mem _ m)) (fun m => hb (List.mem_cons_of_mem _ m)) h.2
    exact ⟨by rw [h.1, this.1], this.2⟩

/-- A line as the program admits it: a hash of 64 characters and a name without a line feed. -/
def GoodLine (l : List Char × List Char) : Prop := l.1.length = 64 ∧ '\n' ∉ l.2

/-- **The text of a listing tells its lines**: two listings with the same text have the same files with the same
hashes and the same needs with the same pins. Nothing can be moved between a name and a hash. -/
theorem text_tells_lines : ∀ (x y : List (List Char × List Char)), (∀ l ∈ x, GoodLine l) → (∀ l ∈ y, GoodLine l) →
    listingText x = listingText y → x = y
  | [], [], _, _, _ => rfl
  | [], b :: _, _, hy, h => by
    have := congrArg List.length h
    simp [listingText, lineText, (hy b List.mem_cons_self).1] at this
  | a :: _, [], hx, _, h => by
    have := congrArg List.length h
    simp [listingText, lineText, (hx a List.mem_cons_self).1] at this
  | a :: xs, b :: ys, hx, hy, h => by
    obtain ⟨a1, a2⟩ := a
    obtain ⟨b1, b2⟩ := b
    have ha := hx (a1, a2) List.mem_cons_self
    have hb := hy (b1, b2) List.mem_cons_self
    simp only [listingText, lineText, List.append_assoc, List.cons_append, List.nil_append] at h
    have h1 := List.append_inj h (ha.1.trans hb.1.symm)
    have h2 := h1.2
    simp only [List.cons.injEq, true_and] at h2
    have h3 := split_unique ha.2 hb.2 h2
    have ih := text_tells_lines xs ys (fun l m => hx l (List.mem_cons_of_mem _ m))
      (fun l m => hy l (List.mem_cons_of_mem _ m)) h3.2
    have h4 : a2 = b2 := h3.1
    rw [h1.1, h4, ih]

/-- The characters of the name of a library, a part and the stem of a file. -/
def alphabet : List Char :=
  ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w',
    'x', 'y', 'z', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '_', '-']

/-- A name: one to 64 characters of the alphabet, the first a letter or a digit. -/
def goodName : List Char → Bool
  | [] => false
  | c :: rest => c != '_' && c != '-' && (c :: rest).all (alphabet.contains ·) && decide (rest.length < 64)

theorem good_name_chars {n : List Char} (h : goodName n = true) : n ≠ [] ∧ ∀ c ∈ n, c ∈ alphabet := by
  cases n with
  | nil => simp [goodName] at h
  | cons c rest =>
    simp only [goodName, Bool.and_eq_true, List.all_eq_true] at h
    exact ⟨by simp, fun d hd => by simpa using h.1.2 d hd⟩

/-- **A name holds nothing that a path, a listing or a file system reads otherwise**: no slash, no dot, no line feed,
no space, no `@`, no backslash, no colon and no capital letter, so that folding case changes no name. -/
theorem alphabet_plain :
    '/' ∉ alphabet ∧ '.' ∉ alphabet ∧ '\n' ∉ alphabet ∧ ' ' ∉ alphabet ∧ '@' ∉ alphabet ∧ '\\' ∉ alphabet
      ∧ ':' ∉ alphabet ∧ alphabet.all (fun c => !c.isUpper) = true := by decide

/-- **A place names one library and one part**: `<library>/<part>` cannot be read two ways. -/
theorem place_unique {l p l' p' : List Char} (hl : goodName l = true) (hl' : goodName l' = true)
    (h : l ++ '/' :: p = l' ++ '/' :: p') : l = l' ∧ p = p' :=
  split_unique (fun m => alphabet_plain.1 ((good_name_chars hl).2 _ m))
    (fun m => alphabet_plain.1 ((good_name_chars hl').2 _ m)) h

theorem names_admitted : goodName "iso-4762".toList = true ∧ goodName "kb2040_1a2b3c4d".toList = true := by decide
theorem names_refused :
    goodName "".toList = false ∧ goodName "..".toList = false ∧ goodName "a/b".toList = false
      ∧ goodName "Iso-4762".toList = false ∧ goodName "-rf".toList = false ∧ goodName "m2.5".toList = false := by decide

/-! ## The listing stored in the lock file

The lock file stores each package's listing beside its pin, so that a changed file can be named. What a build takes is
then held against the stored listing, and the stored listing against the pin. Without the second, a hand that changes a
file and writes its new hash into the stored listing would pass. -/

section Stored
variable {Content Listing : Type} [DecidableEq Listing] (hashL : Listing → Nat) (listingOf : Content → Listing)

structure StoredLine (Listing : Type) where
  name : String
  pin : Nat
  listing : Listing

def resolveStored (lock : List (StoredLine Listing)) (store : String → Option Content) (name : String) : Option Content :=
  match lock.find? (fun e => e.name == name), store name with
  | some e, some c => if listingOf c = e.listing ∧ hashL e.listing = e.pin then some c else none
  | _, _ => none

/-- **What a build takes has the listing whose hash is the pin of its line.** -/
theorem resolveStored_sound (lock : List (StoredLine Listing)) (store : String → Option Content) (name : String)
    (c : Content) (h : resolveStored hashL listingOf lock store name = some c) :
    store name = some c ∧ ∃ e ∈ lock, e.name = name ∧ hashL (listingOf c) = e.pin := by
  unfold resolveStored at h
  cases hl : lock.find? (fun e => e.name == name) with
  | none => simp [hl] at h
  | some e =>
    cases hs : store name with
    | none => simp [hl, hs] at h
    | some c' =>
      simp only [hl, hs] at h
      by_cases hp : listingOf c' = e.listing ∧ hashL e.listing = e.pin
      · simp only [hp, and_self, ite_true, Option.some.injEq] at h
        subst h
        exact ⟨rfl, e, List.mem_of_find?_eq_some hl, by simpa using List.find?_some hl, by rw [hp.1]; exact hp.2⟩
      · simp [hp] at h

/-- A file changed by hand, with its new hash written into the stored listing and the pin left alone, is not taken. -/
theorem stored_listing_without_its_pin_is_refused :
    resolveStored (Content := Nat) (Listing := Nat) (fun l => l) (fun c => c) [{ name := "bolt", pin := 1, listing := 2 }]
      (fun _ => some 2) "bolt" = none := by decide

end Stored

#print axioms Warehouse.eq_of_perm_sorted
#print axioms Warehouse.listing_reordered
#print axioms Warehouse.listing_tells_files
#print axioms Warehouse.resolve_sound
#print axioms Warehouse.one_line_for_a_name
#print axioms Warehouse.resolve_is_what_was_pinned
#print axioms Warehouse.resolve_other
#print axioms Warehouse.closed_iff
#print axioms Warehouse.closed_whole_reaches_inside
#print axioms Warehouse.resolveStored_sound
#print axioms Warehouse.stored_listing_without_its_pin_is_refused
#print axioms Warehouse.split_unique
#print axioms Warehouse.text_tells_lines
#print axioms Warehouse.good_name_chars
#print axioms Warehouse.alphabet_plain
#print axioms Warehouse.place_unique
#print axioms Warehouse.names_admitted
#print axioms Warehouse.names_refused

end Warehouse
