import Signals
import Fits
import Curves
/-!
# The everyday words, written in the core

This file and the four after it are the only ones that name things: `Meaning.lean`, `Words.lean`, `Witness.lean` and
`Electronics.lean`, which has the words of a circuit. This one holds today's vocabulary word for word, as the program
has it, and writes each word as parts of the core: measures with a shape of law. Every function here matches every case,
so a new word without a translation does not compile. `Meaning.lean` and `Words.lean` state what each word means on its
own and prove that its parts mean that. `Witness.lean` works small models out in full. `tie.ts` checks that the words
here are the words of the program, that a number still counts what it counted when it was given its place, and that each
word has its theorem.
-/
namespace Phys
open Lean Grind
variable {K : Type} [Number K]

/-! ## The primitives of geometry -/

/-- What geometry measures. Frames, points, paths, regions and fields are known by their numbers.

The six ways of `apart` are three shifts along the axes of the first frame and three turns about them: the turn that
leads from the first frame to the second, along those axes. A frame that turns about one axis only is counted on past
a full turn. Two regions touch in several points at once, and geometry numbers them. A number that has no point at a
moment has a gap above nought and rows of nought. The ways of `slip` at a point are two along the surface, one of
turning on the spot and two of rolling. -/
inductive Prim
  | own (i : Nat)
  | apart (a b : Nat) (way : Nat)
  | place (frame point way : Nat)
  | distance (p q : Nat)
  | along (path : Nat)
  | wraps (path region : Nat)
  | lean (a b : Nat)
  | gap (a b : Nat) (point : Nat)
  | slip (a b : Nat) (point way : Nat)
  | slope (field cell way : Nat)
  | level (field node way : Nat)
deriving DecidableEq

abbrev M (K : Type) := Measure K Prim
abbrev P (K : Type) := Part K Prim

def less (a b : M K) : M K := .plus a (.times (-1) b)
def nothing : M K := .times 0 (.prim (.own 0))

/-- A part of one measure. -/
def one (id : Nat) (m : M K) (shape : Shape K Prim) : P K := { id := id, measure := fun _ => m, shape := shape }

/-- A measure that stays at `c`. -/
def lockAt (id : Nat) (c : K) (m : M K) : P K := one id m (.bounds (some c) (some c))
def lock (id : Nat) (m : M K) : P K := lockAt id 0 m

/-- Some of the six ways of two frames, all held at nought by one part. -/
def lockWays (id a b : Nat) : List Nat → List (P K)
  | [] => []
  | way :: more =>
      [{ id := id, k := more.length + 1, measure := fun j => .prim (.apart a b ((way :: more).getD j 0)),
         shape := .bounds (some 0) (some 0) }]

/-- The locks between two frames are two parts at most: one of the ways that shift, whose effort is a force, and one of
the ways that turn, whose effort is a torque. -/
def locks (id a b : Nat) (shifts turns : List Nat) : List (P K) := lockWays id a b shifts ++ lockWays (id + 1) a b turns

/-- A law as a shape with no signal in it. -/
def plainShape : Law K → Shape K Prim
  | .responds held still answer => .responds (.steady 1) held still answer
  | .carries m => .carries m
  | .rubs most => .rubs (.steady most)
  | .bounds lo hi => .bounds lo hi
  | .passes w => .passes (fun j i => .steady (w j i))
  | .gives u => .gives (fun j => .steady (u j))
  | .sets g dg ddg => .sets (fun j => .steady (g j)) (fun j => .steady (dg j)) (fun j => .steady (ddg j))

/-- A responding law of one component as a shape. -/
def oneShape (o : One K) : Shape K Prim := plainShape o.law

def gives1 (u : Signal K Prim) : Shape K Prim := .gives (fun _ => u)
def sets1 (g dg ddg : Signal K Prim) : Shape K Prim := .sets (fun _ => g) (fun _ => dg) (fun _ => ddg)

/-! ## Regions: the forms of a shape -/

/-- How a region is stored. `store` is the number of a stored complex of cells. -/
inductive Enc (K : Type)
  | point
  | cells (dim : Nat) (store : Nat)
  | bounded (store : Nat)
  | stretch (way : Nat) (h : K) (of : Enc K)
  | round (flat : Bool) (r : K) (of : Enc K)
  | image (x y z : K) (of : Enc K)
  | half

/-- Which points a stored region has. `stored` says it for the stored complexes, and `enclosed` for what a closed
complex encloses. -/
def Enc.has (stored enclosed : Nat → K → K → K → Prop) : Enc K → K → K → K → Prop
  | .point, x, y, z => x = 0 ∧ y = 0 ∧ z = 0
  | .cells _ store, x, y, z => stored store x y z
  | .bounded store, x, y, z => enclosed store x y z
  | .stretch way h of, x, y, z =>
      ∃ t, -h ≤ t ∧ t ≤ h ∧
        (match way with
          | 0 => of.has stored enclosed (x - t) y z
          | 1 => of.has stored enclosed x (y - t) z
          | _ => of.has stored enclosed x y (z - t))
  | .round true r of, x, y, z =>
      ∃ a b, of.has stored enclosed a b z ∧ (x - a) * (x - a) + (y - b) * (y - b) ≤ r * r
  | .round false r of, x, y, z =>
      ∃ a b c, of.has stored enclosed a b c ∧ (x - a) * (x - a) + (y - b) * (y - b) + (z - c) * (z - c) ≤ r * r
  | .image sx sy sz of, x, y, z => ∃ a b c, of.has stored enclosed a b c ∧ x = sx * a ∧ y = sy * b ∧ z = sz * c
  | .half, _, _, z => z ≤ 0

inductive Form (K : Type)
  | Box (x y z : K)
  | Ellipsoid (x y z : K)
  | Cylinder (r h : K)
  | Capsule (r h : K)
  | Plane
  | Mesh (surface : Nat)

def Form.region : Form K → Enc K
  | .Box x y z => .stretch 2 z (.stretch 1 y (.stretch 0 x .point))
  | .Ellipsoid x y z => .image x y z (.round false 1 .point)
  | .Cylinder r h => .stretch 2 h (.round true r .point)
  | .Capsule r h => .round false r (.stretch 2 h .point)
  | .Plane => .half
  | .Mesh surface => .bounded surface

/-! ## Bodies, joints and what drives them -/

/-- Something that changes as its file says: how fast it goes, what that has added up to, and how fast that changes. For the
way of a body the sum is where it is. For a voltage it is what the voltage has added up to. -/
structure Course (K : Type) where
  sum : K → K
  value : K → K
  slope : K → K

inductive Kind (K : Type)
  | Free
  | Fixed
  | Moved (course : Nat → Course K)

/-- A body that is free has six coordinates and no part. One that is fixed has each of its six ways set to what it is at
the start, `place`. One that its file moves has each set to what it is at the time. -/
def Kind.parts (id world body : Nat) (place : Nat → K) : Kind K → List (P K)
  | .Free => []
  | .Fixed => [0, 1, 2, 3, 4, 5].map (fun w =>
      one (id + w) (.prim (.apart world body w)) (sets1 (.steady (place w)) (.steady 0) (.steady 0)))
  | .Moved course => [0, 1, 2, 3, 4, 5].map (fun w =>
      one (id + w) (.prim (.apart world body w))
        (sets1 (.clock (course w).sum) (.clock (course w).value) (.clock (course w).slope)))

/-- What a rigid body carries: six points, two on each of its own axes, each with a sixth of its mass. How far out the
points on each axis are is what its three moments of inertia fix. -/
def carried (id frame : Nat) (points : Nat → Nat) (mass : K) : List (P K) :=
  [0, 1, 2, 3, 4, 5].map (fun p =>
    ({ id := id + p, k := 3, measure := fun way => .prim (.place frame (points p) way), shape := .carries (mass / 6) } : P K))

inductive Motion (K : Type)
  | Turn (limits : Option (K × K))
  | Slide (limits : Option (K × K))
  | Ball (cone : Option K)
  | Hold

def within (id : Nat) (m : M K) : Option (K × K) → List (P K)
  | none => []
  | some (lo, hi) => [one id m (.bounds (some lo) (some hi))]

def leaning (id : Nat) (m : M K) : Option K → List (P K)
  | none => []
  | some most => [one id m (.bounds none (some most))]

/-- A joint between the frames `a` and `b`. Its own axis is the first. The way it leaves free is way 3 for a turn
and way 0 for a slide. -/
def Motion.parts (id a b : Nat) : Motion K → List (P K)
  | .Turn limits => locks id a b [0, 1, 2] [4, 5] ++ within (id + 6) (.prim (.apart a b 3)) limits
  | .Slide limits => locks id a b [1, 2] [3, 4, 5] ++ within (id + 6) (.prim (.apart a b 0)) limits
  | .Ball cone =>
      locks id a b [0, 1, 2] [] ++ leaning (id + 6) (.prim (.lean a b)) cone
  | .Hold => locks id a b [0, 1, 2] [3, 4, 5]

/-- Joints one after the other between the frame `a` and a body: each with the frame that it moves, which the next one goes on
from. Nothing is in the frames between, so they need no part. -/
def chain (id a : Nat) : List (Motion K × Nat) → List (P K)
  | [] => []
  | (m, b) :: more => m.parts id a b ++ chain (id + 8) b more

structure Drive (K : Type) where
  stiffness : K
  damping : K
  target : K
  speed : K
  most : Option K
  yields : Option K

open Classical in
/-- A number held within a greatest size, where there is one. -/
noncomputable def heldIn (most : Option K) (x : K) : K :=
  match most with
  | none => x
  | some m => clamp m x

open Classical in
/-- The law of a drive without a speed. Without stiffness it only resists. -/
noncomputable def Drive.law (d : Drive K) : One K :=
  match d.most with
  | none => One.linear d.stiffness d.target d.damping
  | some most =>
      if d.stiffness = 0 then One.resists (fun r => clamp most (d.damping * r))
      else One.upTo d.stiffness (1 / d.stiffness) d.target d.damping most

open Classical in
/-- What a drive does on the measure `m`. Without a speed it is a law that responds. With a speed and no greatest
force it is that law and an effort from outside, the damping times the speed. With a speed and a greatest force it
is one effort from outside, made of the value and the rate of the measure. -/
noncomputable def Drive.acts (id : Nat) (m : M K) (d : Drive K) : List (P K) :=
  if d.speed = 0 then [one id m (oneShape d.law)]
  else match d.most with
    | none => [one id m (oneShape (One.linear d.stiffness d.target d.damping)),
               one (id + 1) m (gives1 (.steady (d.damping * d.speed)))]
    | some most =>
        [one id m (gives1 (.curve (clamp most)
          (.plus (.times (.steady d.stiffness) (.plus (.steady d.target) (.times (.steady (-1)) (.value m))))
            (.times (.steady d.damping) (.plus (.steady d.speed) (.times (.steady (-1)) (.rate m)))))))]

/-- A drive on the measure `free`. One that yields acts on the difference to a coordinate `set`, which is rubbed with the
effort at which it yields. `yields` is how far from its target it goes before that, so the effort is the stiffness
times it. Every one of its six numbers has a place. -/
noncomputable def Drive.parts (id set : Nat) (free : M K) (d : Drive K) : List (P K) :=
  match d.yields with
  | none => d.acts id free
  | some far =>
      d.acts id (less free (.prim (.own set))) ++ [one (id + 2) (.prim (.own set)) (.rubs (.steady (d.stiffness * far)))]

/-- What rubs in a joint. -/
def rubbing (id : Nat) (free : M K) (friction : K) : P K := one id free (.rubs (.steady friction))

/-! ## Ties -/

inductive Hold (K : Type)
  | Follow (joint leader : Nat) (ratio : K)
  | Meet (a b : Nat)
  | Hinge (a b : Nat)
  | Weld (a b : Nat)
  | Reach (p q : Nat) (least : K) (most : Option K)

structure Breaks (K : Type) where
  force : K
  torque : K

/-- What a tie is made of. `free` gives for each joint the measure of the way that it leaves free, and `start` the value
of that measure where the model begins: a joint follows another by how far each has gone from there. -/
def Hold.parts (id : Nat) (free : Nat → M K) (start : Nat → K) : Hold K → List (P K)
  | .Follow joint leader ratio =>
      [lockAt id (start joint - ratio * start leader) (less (free joint) (.times ratio (free leader)))]
  | .Meet a b => locks id a b [0, 1, 2] []
  | .Hinge a b => locks id a b [0, 1, 2] [4, 5]
  | .Weld a b => locks id a b [0, 1, 2] [3, 4, 5]
  | .Reach p q least most => [one id (.prim (.distance p q)) (.bounds (some least) most)]

/-- A tie that can break. Its parts are one group, so it lets go as a whole and for good, when the force along the ways
that shift or the torque along the ways that turn is larger than it bears. The size of each is that of all its ways
together. `id` is the number of its first part. A force or a torque that nothing breaks is none. -/
def breaking (b : Breaks (Option K)) (id : Nat) (parts : List (P K)) : List (P K) :=
  parts.map (fun part => { part with most := if part.id = id then b.force else b.torque, group := some id })

/-! ## Paths that pull -/

inductive GuideKind
  | Point
  | Round

/-- Two runs of a path and what lies between them. Through a point the two runs are one length with one effort.
Round a region each run has its own length, less or more what has passed from one to the other, and its own effort,
and what has passed is rubbed with at most the sum of the two efforts times a curve of the angle by which the path
lies round. `passed` is the coordinate that holds how much has passed. -/
noncomputable def GuideKind.parts (id run1 run2 passed path region : Nat) (law1 law2 : One K) (grips : K → K) :
    GuideKind → List (P K)
  | .Point => [one id (.plus (.prim (.along run1)) (.prim (.along run2))) (oneShape law1)]
  | .Round =>
      [one id (less (.prim (.along run1)) (.prim (.own passed))) (oneShape law1),
       one (id + 1) (.plus (.prim (.along run2)) (.prim (.own passed))) (oneShape law2),
       one (id + 2) (.prim (.own passed))
         (.rubs (.times (.plus (.effort id 0) (.effort (id + 1) 0)) (.curve grips (.value (.prim (.wraps path region))))))]

inductive Route (K : Type)
  | Through (strands : List (K × Nat))
  | Winds (turns : List (Nat × K))

/-- The measure of a route. A strand is a path and what its length is divided by. A turn is a joint and how much of the
way that it leaves free, `free`, is wound. -/
def Route.measure (free : Nat → M K) : Route K → M K
  | .Through strands => strands.foldr (fun s m => .plus (.times (1 / s.1) (.prim (.along s.2))) m) nothing
  | .Winds turns => turns.foldr (fun t m => .plus (.times t.2 (free t.1)) m) nothing

structure Tendon (K : Type) where
  route : Route K
  limits : Option (K × K)
  stiffness : K
  damping : K
  rest : Option (K × K)
  yields : Option K
  friction : K
  area : Option K

/-- The band of rest of a tendon. `slack` is its length with every joint where that joint's own spring rests, which is its
rest when none is given. It is not its length where the model begins. -/
def Tendon.band (slack : K) (t : Tendon K) : K × K :=
  match t.rest with
  | none => (slack, slack)
  | some r => r

/-- A tendon whose guides do not rub. `set` is the coordinate that holds how far it has yielded. Its `area` says how
thick to draw it and what stress its effort is, and makes no part. `yields` is how far it is stretched before it stays
longer, so the effort at which it does is the stiffness times it. -/
noncomputable def Tendon.parts (id set : Nat) (free : Nat → M K) (slack : K) (t : Tendon K) : List (P K) :=
  let m := t.route.measure free
  let law := oneShape (One.band t.stiffness (t.band slack).1 (t.band slack).2 t.damping)
  within id m t.limits ++
    (match t.yields with
      | none => [one (id + 1) m law]
      | some far =>
          [one (id + 1) (less m (.prim (.own set))) law,
           one (id + 2) (.prim (.own set)) (.rubs (.steady (t.stiffness * far)))]) ++
    [rubbing (id + 3) m t.friction]

inductive PullOn
  | Tendon (i : Nat)
  | Joint (i : Nat)

/-- What a muscle does, as the core has it: the share of its gain at each length and at each speed, what it holds back
with at rest, how long it takes to wake and to sleep when it is so far awake, and how it goes from the one to the other:
`blends` is one where it is told far more than it does and nought where it is told far less. -/
structure Muscle (K : Type) where
  byLength : K → K
  bySpeed : K → K
  rest : Pieces K
  wakes : K → K
  sleeps : K → K
  blends : K → K

structure Pull (K : Type) where
  on : PullOn
  gain : K
  range : Option (K × K)
  most : Option (K × K)
  muscle : Option (Muscle K)

open Classical in
noncomputable def heldBetween (range : Option (K × K)) (x : K) : K :=
  match range with
  | none => x
  | some (lo, hi) => if x < lo then lo else if hi < x then hi else x

/-- What steers a pull: the live signal held in its range. -/
noncomputable def Pull.asked (live : Nat) (p : Pull K) : Signal K Prim := .curve (heldBetween p.range) (.live live)

/-- A pull on the measure `m`, steered by the live signal `live`. A plain pull gives its gain times what the signal
asks for, which its most holds before the gain does anything. A muscle has a coordinate `awake`, which resists by a time and is given what is asked beyond it, so that it
follows the signal in that time; an effort that it brings in from outside by its length, its speed and how awake it is;
and an effort at rest that it does not bring in but keeps. The curves count the way in which it is drawn out, so a muscle
that pulls the other way round is this on that measure times minus one. -/
noncomputable def Pull.parts (id live awake : Nat) (m : M K) (p : Pull K) : List (P K) :=
  match p.muscle with
  | none => [one id m (gives1 (.times (.steady p.gain) (.curve (heldBetween p.most) (p.asked live))))]
  | some c =>
      let a : Signal K Prim := .value (.prim (.own awake))
      let more : Signal K Prim := .plus (p.asked live) (.times (.steady (-1)) a)
      let takes : Signal K Prim := .plus (.curve c.sleeps a)
        (.times (.curve c.blends more) (.plus (.curve c.wakes a) (.times (.steady (-1)) (.curve c.sleeps a))))
      [one id m (gives1 (.times (.steady p.gain) (.curve (heldBetween p.most)
         (.times (.times (.curve c.byLength (.value m)) (.curve c.bySpeed (.rate m))) a)))),
       one (id + 1) m (oneShape (c.rest.one (fun _ => 0))),
       one (id + 2) (.prim (.own awake)) (.responds takes (fun _ => 0) (fun _ _ => 0) (fun _ r j => r j)),
       one (id + 3) (.prim (.own awake)) (gives1 more)]

/-- What a hand takes hold of: a point of a rigid part, of a soft one or of a path, and the point where the finger is,
whose three coordinates are set from outside. The hold responds on how far the first is from the second, all three ways
at once, with a stiffness and a resistance. Its effort is never of a size beyond a most: `held` gives the nearest effort
that is within it. -/
noncomputable def hold (id world point finger : Nat) (stiffness damping : K) (held : (Nat → K) → Nat → K) : P K :=
  { id := id, k := 3,
    measure := fun way => less (.prim (.place world point way)) (.prim (.place world finger way)),
    shape := plainShape (.heldWithin 3 stiffness (1 / stiffness) damping held) }

/-! ## Things that give way, and things that touch -/

inductive SoftForm (K : Type)
  | Solid (cells : Nat)
  | Sheet (cells : Nat) (thickness : K)
  | Wire (cells : Nat) (radius : K)

/-- In how many ways one cell of a soft thing can change shape: a solid can stretch three ways and shear three, a
sheet can do three things in its plane and bend three ways, a wire can stretch, bend two ways and twist. -/
def SoftForm.ways : SoftForm K → Nat
  | .Solid _ => 6
  | .Sheet _ _ => 6
  | .Wire _ _ => 4

/-- One way in which a cell answers: a mix of the ways in which it can change shape, given by a share of each, and the
stiffness and the damping on that mix. -/
structure Mix (K : Type) where
  share : Nat → K
  stiffness : K
  damping : K

/-- The shares of the first `n` ways, added up as one measure. -/
def mixed (way : Nat → M K) (share : Nat → K) : Nat → M K
  | 0 => nothing
  | n + 1 => .plus (mixed way share n) (.times (share n) (way n))

/-- One cell of a soft thing: a linear law on each of its mixes. A material that is squeezed one way and swells another
is a mix of several ways, so a table of stiffnesses is no other law. `mathlib/RealLaws.lean` proves that every table that takes
work can be written as such mixes. -/
def SoftForm.cell (id field cell : Nat) (mixes : List (Mix K)) (f : SoftForm K) : List (P K) :=
  (List.range mixes.length).map (fun i =>
    match mixes[i]? with
    | some mix => one (id + i) (mixed (fun w => .prim (.slope field cell w)) mix.share f.ways)
        (oneShape (One.linear mix.stiffness 0 mix.damping))
    | none => one (id + i) nothing (gives1 (.steady 0)))

/-- The mixes of a solid that is alike in all directions: the three stretches together by `swell`, and each of the six
ways by itself, a stretch by twice `shear` and a shear by `shear`. -/
def alike (swell shear damping : K) : List (Mix K) :=
  ⟨fun w => if w < 3 then 1 else 0, swell, swell * damping⟩ ::
    (List.range 6).map (fun i =>
      let s := if i < 3 then 2 * shear else shear
      ⟨fun w => if w = i then 1 else 0, s, s * damping⟩)

/-- What stays dented of a cell. The ways listed in `gives` have given way by the coordinates `inside`, which are rubbed
together with one most, each weighed by `weigh` so that they count alike. A solid that yields keeps its volume: with
`keeps`, the three stretches inside add up to nought. What yields by stretching and what yields by bending are two of
these, because a force and a torque are not added. -/
def dents (id : Nat) (inside : Nat → Nat) (weigh : Nat → K) (gives : List Nat) (keeps : Bool) (most : K) : List (P K) :=
  { id := id, k := gives.length, measure := fun j => .times (weigh (gives.getD j 0)) (.prim (.own (inside (gives.getD j 0)))),
    shape := .rubs (.steady most) } ::
  (if keeps then [lock (id + 1) (.plus (.prim (.own (inside 0))) (.plus (.prim (.own (inside 1))) (.prim (.own (inside 2)))))]
   else [])

/-- The numbers of a material, and the form of law in which each has its place. -/
inductive MaterialValue
  | density
  | friction
  | spin
  | roll
  | bounce
  | young
  | poisson
  | yields
  | damping

inductive Place
  | carries
  | rubsBy (slip : Nat)
  | landsBack
  | responds
  | rubsWithin

def MaterialValue.place : MaterialValue → Place
  | .density => .carries
  | .friction => .rubsBy 0
  | .spin => .rubsBy 2
  | .roll => .rubsBy 3
  | .bounce => .landsBack
  | .young => .responds
  | .poisson => .responds
  | .yields => .rubsWithin
  | .damping => .responds

/-- What rubs at a point where two regions touch: `k` ways from `way` on, with at most `much` times the effort that
holds the regions apart there. -/
def rubbed (id k a b point way hold : Nat) (much : K) : P K :=
  { id := id, k := k, measure := fun j => .prim (.slip a b point (way + j)),
    shape := .rubs (.times (.steady (-much)) (.effort hold 0)) }

/-- Two regions that touch at one point. The gap there is bounded from below. The slip along the surface is rubbed with at
most `grip` times the effort of that bound, turning on the spot with at most `spin` times it and rolling with at most
`roll` times it, each alike in all its directions. `back` is the share of its speed with which a thing comes back. -/
def touchingAt (id a b point : Nat) (grip spin roll back : K) : List (P K) :=
  [{ one id (.prim (.gap a b point)) (.bounds (some 0) none) with back := some back },
   rubbed (id + 1) 2 a b point 0 id grip,
   rubbed (id + 2) 1 a b point 2 id spin,
   rubbed (id + 3) 2 a b point 3 id roll]

/-- Two regions that may touch, at up to `points` points at once. A block that lies on a face is held at several, and what
each bears is the model's answer. -/
def touching (id a b points : Nat) (grip spin roll back : K) : List (P K) :=
  (List.range points).flatMap (fun point => touchingAt (id + 4 * point) a b point grip spin roll back)

/-! ## Circuits and what turns -/

inductive Wave (K : Type)
  | Steady (value : K)
  | Pulse (low high after on edge every : K)
  | Sine (middle height hertz : K)

inductive Is (K : Type)
  | Resistor (ohms : K)
  | Capacitor (farads start : K)
  | Coil (henries start : K)
  | Volts (wave : Wave K)
  | Amps (wave : Wave K)
  | Diode (leak softness : K)
  | Switch (closes closed : K)

def across (a b : Nat) : M K := less (.prim (.own a)) (.prim (.own b))

open Classical in
noncomputable def lets (closes closed t : K) : K := if t < closes then 0 else 1 / closed

/-- The point that all voltages are counted from. What its voltage has added up to is nought. -/
def ground (id : Nat) : P K := lock id (.prim (.own 0))

/-- One element of a circuit between the points `a` and `b`. The effort is the current that runs through it from `a` to
`b`, for a source of current too. The coordinate of a point is what its voltage has added
up to over time, so the rate of the measure is the voltage across and the effort is the current through. -/
noncomputable def Is.parts (id a b : Nat) (course : Wave K → Course K) (bent : K → K → K → K) : Is K → List (P K)
  | .Resistor ohms => [one id (across a b) (oneShape (One.resists (fun r => r / ohms)))]
  | .Capacitor farads _ => [one id (across a b) (.carries farads)]
  | .Coil henries _ => [one id (across a b) (oneShape (One.linear (1 / henries) 0 0))]
  | .Volts wave =>
      [one id (across a b) (sets1 (.clock (course wave).sum) (.clock (course wave).value) (.clock (course wave).slope))]
  | .Amps wave => [one id (across a b) (gives1 (.times (.steady (-1)) (.clock (course wave).value)))]
  | .Diode leak softness => [one id (across a b) (oneShape (One.resists (bent leak softness)))]
  | .Switch closes closed =>
      [one id (across a b) (.responds (.clock (lets closes closed)) (fun _ => 0) (fun _ _ => 0) (fun _ r j => r j))]

/-- A coil that turns a shaft. Its energy is kept in what its voltage has added up to less a number `turns` times
the angle of the shaft. Nothing else is needed for a motor or a generator. -/
def turning (id flux angle : Nat) (henries turns : K) : P K :=
  one id (less (.prim (.own flux)) (.times turns (.prim (.own angle)))) (oneShape (One.linear (1 / henries) 0 0))

/-! ## Studies -/

inductive Physics
  | Solid
  | Flux

/-- How many values a point of the field has. -/
def Physics.ways : Physics → Nat
  | .Solid => 3
  | .Flux => 1

inductive StudyKind
  | Strength | Buckling | Tones | Sound | Shaking | Knock | Heat | Flow | Seepage | Charge | Current | Magnetism | Lightest | Printing
  | Balance | Equation | Circuit

inductive StudyHold
  | Fixed | Slides | Temperature | Film | Voltage | Open | Value | Radiates | Floats | Sticks | Starts | Weighs | Fades

inductive StudyCause
  | Push | Pressure | Twist | Gravity | Spin | Warmth | Amperes | Stream | Magnet | Source | Shake | Knock | Fall | Sweep | Pulses | Alternates

/-- How what holds a part goes along one way: to and fro for ever, once with half a sine from rest, or from the speed that it has to
rest with half a sine. `long` is how many seconds the half sine takes. -/
inductive Ground (K : Type)
  | ToAndFro (peak hertz : K)
  | Knocked (peak long : K)
  | Stopped (speed long : K)

/-- A motion from outside: the sum of the course is the place, its value the speed and its slope how that speeds up. -/
def follows (c : Course K) : Shape K Prim := sets1 (.clock c.sum) (.clock c.value) (.clock c.slope)

/-- The voltage of a pin that is switched, or that swings: `volts` at its most, `hertz` times a second, and on for the share `share` of the
time. It takes a thousandth of its turn to go up, and as long to go down. -/
def pulses (volts hertz share : K) : Wave K := .Pulse 0 volts 0 (share / hertz) (1 / 1000 / hertz) (1 / hertz)
def alternates (volts hertz : K) : Wave K := .Sine 0 volts hertz

/-- What a kind of study asks, and of how many values at a point. A study and a trial are one model with different
questions. `lasts` says whether the study states for how long: heat without it asks where the model settles. -/
def StudyKind.asks (lasts : Bool) : StudyKind → Asked × Nat
  | .Strength => (.steady, 3)
  | .Buckling => (.ways, 3)
  | .Tones => (.ways, 3)
  | .Sound => (.ways, 1)
  | .Shaking => (.overTime, 3)
  | .Knock => (.overTime, 3)
  | .Heat => (if lasts then .overTime else .steady, 1)
  | .Flow => (.steady, 3)
  | .Seepage => (.steady, 1)
  | .Charge => (.steady, 1)
  | .Current => (.steady, 1)
  | .Magnetism => (.steady, 1)
  | .Lightest => (.best, 3)
  | .Printing => (.overTime, 3)
  | .Balance => (.steady, 3)
  | .Equation => (.steady, 1)
  | .Circuit => (if lasts then .overTime else .steady, 1)

/-- What the coordinates of a kind of study count. The grid of a flow stays where it is and the matter moves through it, so
a flow that is settled still goes on. A point of a circuit adds up its voltage (`Is.parts`). -/
def StudyKind.counts : StudyKind → Counts
  | .Flow => .passed
  | .Circuit => .passed
  | _ => .now

/-- How a word of a study meets the core: a shape of law on each of some ways, a shape that is there only
until a print is so high, one shape for each number of which the worst counts, or a part of the question. -/
inductive Meets (K : Type)
  | shape (sh : Shape K Prim) (ways : Nat)
  | until (height : K) (sh : Shape K Prim) (ways : Nat)
  | worst (sh : K → Shape K Prim) (ways : Nat)
  | begins

/-- What holds a place. `value` is the number given, and `toward` is the value of the surroundings. For a place that
radiates, `fourth` is the curve of the fourth power and `kept` is the energy whose slope at `x` is
`fourth x - fourth toward`; the reader of the file gives both, and continues the fourth power below nothing so that it
keeps rising. For a cell that floats, `value` is the weight of the water in its place, `toward` how high the water stands,
`high` how high the cell is and `per` one over `value / high`. For something heavy, `value` is its mass in kilograms. What fades is
the coordinate of one tone: `value` is the share, and `high` the damping at which that tone would just not swing (`fades_swings`). -/
noncomputable def StudyHold.meets (value toward high per : K) (fourth kept : K → K) : StudyHold → Meets K
  | .Fixed => .shape (sets1 (.steady 0) (.steady 0) (.steady 0)) 3
  | .Slides => .shape (sets1 (.steady 0) (.steady 0) (.steady 0)) 1
  | .Temperature => .shape (sets1 (.steady value) (.steady 0) (.steady 0)) 1
  | .Film => .shape (oneShape (One.linear value toward 0)) 1
  | .Voltage => .shape (sets1 (.steady value) (.steady 0) (.steady 0)) 1
  | .Open => .shape (gives1 (.steady 0)) 1
  | .Value => .shape (sets1 (.steady value) (.steady 0) (.steady 0)) 1
  | .Radiates => .shape (oneShape ⟨fun x => value * kept x, fun x => value * (fourth x - fourth toward),
      fun x _ => value * (fourth x - fourth toward)⟩) 1
  | .Floats => .shape (oneShape (One.afloat value high per toward)) 1
  | .Sticks => .until value (sets1 (.steady 0) (.steady 0) (.steady 0)) 3
  | .Starts => .begins
  | .Weighs => .shape (.carries value) 3
  | .Fades => .shape (oneShape (One.linear 0 0 (value * high))) 1

/-- What acts on a place. `amount` is the number given, and `far` measures how far a point is from the axis of a
spin. A magnet acts on the slopes of the level, by so much as it is magnetised along each way. A stream sets how fast the matter at a place moves: the coordinate there is how far it has moved.
What shakes a part moves what holds it, along each of the three ways. `ground` gives the course of that, and `times` is how many times a
second it goes to and fro, or how many seconds a knock takes. The `amount` is how much it speeds up at the peak, and for a fall the
speed at which it lands (`fall_speed`), both along the way. A pin that is switched is on for the share `share` of the time, and
`wave` gives the course of its voltage. -/
def StudyCause.meets (amount times share : K) (far : M K) (ground : Ground K → Course K) (wave : Wave K → Course K) : StudyCause → Meets K
  | .Push => .shape (gives1 (.steady amount)) 3
  | .Pressure => .shape (gives1 (.steady amount)) 1
  | .Twist => .shape (gives1 (.steady amount)) 1
  | .Gravity => .shape (gives1 (.steady amount)) 1
  | .Spin => .shape (gives1 (.times (.steady amount) (.value far))) 1
  | .Warmth => .shape (gives1 (.steady amount)) 1
  | .Amperes => .shape (gives1 (.steady amount)) 1
  | .Stream => .shape (sets1 (.clock (fun t => amount * t)) (.steady amount) (.steady 0)) 1
  | .Magnet => .shape (gives1 (.steady amount)) 3
  | .Source => .shape (gives1 (.steady amount)) 1
  | .Shake => .shape (follows (ground (.ToAndFro amount times))) 3
  | .Knock => .shape (follows (ground (.Knocked amount times))) 3
  | .Fall => .shape (follows (ground (.Stopped amount times))) 3
  | .Sweep => .worst (fun hertz => follows (ground (.ToAndFro amount hertz))) 3
  | .Pulses => .shape (follows (wave (pulses amount times share))) 1
  | .Alternates => .shape (follows (wave (alternates amount times))) 1

/-- What is done to a pin of a circuit is an element of the circuit between the pin and the ground. A voltage that is held is a
steady wave here, because the coordinate of a pin adds its voltage up. -/
def StudyHold.pinned (value : K) : StudyHold → Option (Is K)
  | .Voltage => some (.Volts (.Steady value))
  | _ => none
def StudyCause.pinned (amount times share : K) : StudyCause → Option (Is K)
  | .Amperes => some (.Amps (.Steady amount))
  | .Pulses => some (.Volts (pulses amount times share))
  | .Alternates => some (.Volts (alternates amount times))
  | _ => none

/-- Where such an element lies: a source of current runs from the ground into the pin, and a voltage is that of the pin above the
ground. -/
def Is.fed (pin : Nat) : Is K → Nat × Nat
  | .Amps _ => (0, pin)
  | _ => (pin, 0)

/-- The three lists of a problem on a grid: a value that is held, a load, and a film that pulls toward a value. -/
def gridHeld (id field node way : Nat) (value : K) : P K :=
  one id (.prim (.level field node way)) (sets1 (.steady value) (.steady 0) (.steady 0))
def gridLoad (id field node way : Nat) (amount : K) : P K :=
  one id (.prim (.level field node way)) (gives1 (.steady amount))
def gridFilm (id field node way : Nat) (pull toward : K) : P K :=
  one id (.prim (.level field node way)) (oneShape (One.linear pull toward 0))

/-- Matter that flows past the points of a grid, where it meets `k` values of how far the matter there has moved.
What it carries resists a change of its speed, it resists each of the six ways in which a cell changes shape, nothing is squeezed, and what the flow
carries along with it passes power between the values by a table of signals. -/
def flowing (id field cell k : Nat) (node : Nat → Nat × Nat) (density thick : K) (along : Nat → Nat → Signal K Prim) :
    List (P K) :=
  let moved : Nat → M K := fun j => .prim (.level field (node j).1 (node j).2)
  [{ id := id, k := k, measure := moved, shape := .carries density },
   { id := id + 1, k := 6, measure := fun w => .prim (.slope field cell w),
     shape := plainShape (.responds (fun _ => 0) (fun _ _ => 0) (fun _ r j => thick * r j)) },
   lock (id + 2) (.plus (.prim (.slope field cell 0)) (.plus (.prim (.slope field cell 1)) (.prim (.slope field cell 2)))),
   { id := id + 3, k := k, measure := moved, shape := .passes along }]

/-- Matter that is laid down at a time: the parts of a cell, none of which is there before. -/
def laid (time : K) (parts : List (P K)) : List (P K) := parts.map (fun p => { p with begins := some time })

/-- What holds until a time, as the bed of a printer does until the print is so high. -/
def holdsUntil (time : K) (parts : List (P K)) : List (P K) := parts.map (fun p => { p with ends := some time })

end Phys
