/-!
# When a gap cannot fail

A gap is a sum of sizes, each counted so many times, and a negative count takes it away. If every size stays within what it may
be off, the gap stays between the two worst cases, whatever the sizes turn out to be and however they hang together.
-/
namespace Analysis

/-- A size as drawn, how far under and over it may be, how often it counts, and what came out. -/
structure Fits.Size where
  is : Rat
  under : Rat
  over : Rat
  times : Rat
  made : Rat

def Fits.Good (s : Fits.Size) : Prop := s.is - s.under ≤ s.made ∧ s.made ≤ s.is + s.over

def Fits.least (s : Fits.Size) : Rat := if 0 ≤ s.times then s.times * (s.is - s.under) else s.times * (s.is + s.over)
def Fits.most (s : Fits.Size) : Rat := if 0 ≤ s.times then s.times * (s.is + s.over) else s.times * (s.is - s.under)

def Fits.sum (f : Fits.Size → Rat) : List Fits.Size → Rat
  | [] => 0
  | s :: rest => f s + Fits.sum f rest

theorem Fits.one (s : Fits.Size) (h : Fits.Good s) : Fits.least s ≤ s.times * s.made ∧ s.times * s.made ≤ Fits.most s := by
  obtain ⟨low, high⟩ := h
  unfold Fits.least Fits.most
  split
  · next p => exact ⟨Rat.mul_le_mul_of_nonneg_left low p, Rat.mul_le_mul_of_nonneg_left high p⟩
  · next p =>
    have q : 0 ≤ -s.times := by grind
    have h1 := Rat.mul_le_mul_of_nonneg_left low q
    have h2 := Rat.mul_le_mul_of_nonneg_left high q
    constructor <;> grind

/-- Whatever comes out of the workshop within its limits, the gap is between the two worst cases. -/
theorem Fits.between (sizes : List Fits.Size) (h : ∀ s ∈ sizes, Fits.Good s) :
    Fits.sum Fits.least sizes ≤ Fits.sum (fun s => s.times * s.made) sizes
      ∧ Fits.sum (fun s => s.times * s.made) sizes ≤ Fits.sum Fits.most sizes := by
  induction sizes with
  | nil => simp only [Fits.sum]; grind
  | cons s rest ih =>
    have h1 := Fits.one s (h s List.mem_cons_self)
    have h2 := ih fun d hd => h d (List.mem_cons_of_mem _ hd)
    simp only [Fits.sum]
    grind

/-- So if the smallest worst case is at least `gap`, every single piece fits. -/
theorem Fits.always (sizes : List Fits.Size) (h : ∀ s ∈ sizes, Fits.Good s) {gap : Rat}
    (enough : gap ≤ Fits.sum Fits.least sizes) : gap ≤ Fits.sum (fun s => s.times * s.made) sizes := by
  have := Fits.between sizes h
  grind

end Analysis

#print axioms Analysis.Fits.one
#print axioms Analysis.Fits.between
#print axioms Analysis.Fits.always
