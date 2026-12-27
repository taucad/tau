//! What one item is drawn with on one surface while shapes are still being built.
//!
//! A surface draws a scene that is kept up to date: the screen, the room, the camera of an agent. It has one lane for each
//! item that it reads. An item wants the shape that its last look named, and its lane draws the newest shape that is
//! built. `specs/scene/SceneDisplay.tla` and `SceneParts.tla` check these rules for several lanes, jobs and surfaces at once.
//!
//! A shape is compared by its list alone. What stands beside the list, such as the root's place and the joints, goes with it.

use super::list::List;

/// A shape as a look named it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Named<S, B> {
    pub shape: S,
    /// What stands beside the shape's list: where the file puts the root, the joints, the statements, the warnings.
    pub beside: B,
}

/// What an item wants to be drawn with.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Want<S, B> {
    /// Its first look has not ended.
    Unknown,
    /// Its look came to an error.
    Nothing,
    Shape(Named<S, B>),
    /// A mesh of the shape cannot be made. The failure is kept, so it is not tried again.
    Lost(Named<S, B>),
    /// The build of the shape was stopped or ran short of memory. Nothing is wrong with it, and the item takes it when
    /// another build completes it.
    GaveUp(Named<S, B>),
    /// The graphics card has no room for the shape.
    Refused(Named<S, B>),
}

/// A shape that a lane draws, or that can still be seen in its picture.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Drawn<S, B> {
    pub named: Named<S, B>,
    /// The last turn at which the item wanted it.
    pub turn: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    /// The screen or the room. It shows something as long as there is anything to show.
    Screen,
    /// The camera of a picture. It never morphs, takes only what its item wants, and draws nothing for an item without a
    /// shape. Its picture is taken when every lane draws what its item wants.
    Camera,
    /// A camera that takes no picture and needs the boxes of the shapes alone. It has nothing on the graphics card.
    Measure,
}

/// Whether a shape can be drawn now.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Standing {
    /// Every mesh on its list is in the store or on the graphics card.
    Built,
    Missing,
    /// A mesh on its list cannot be made.
    Lost,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Lane<S, B> {
    pub kind: Kind,
    pub want: Want<S, B>,
    pub draws: Option<Drawn<S, B>>,
    /// Earlier shapes that can still be seen, because a morph or a fade goes on.
    pub seen: List<Drawn<S, B>>,
    /// Counts the changes of what the item wants.
    pub turn: u64,
    /// The shape that is being built, as the item wanted it last, if it did since the build began.
    pub asked: Option<Drawn<S, B>>,
}

impl<S: Clone + PartialEq, B: Clone> Lane<S, B> {
    pub fn new(kind: Kind) -> Lane<S, B> {
        Lane { kind, want: Want::Unknown, draws: None, seen: List::new(), turn: 0, asked: None }
    }

    /// The shape that the item wants now.
    pub fn wanted(&self) -> Option<&Named<S, B>> {
        if let Want::Shape(named) = &self.want {
            Some(named)
        } else {
            None
        }
    }

    /// The item wants a shape that its lane does not draw, because it is not built.
    pub fn needs_build(&self) -> bool {
        self.wanted().is_some_and(|named| !self.is_drawn(&named.shape))
    }

    pub fn is_drawn(&self, shape: &S) -> bool {
        self.draws.as_ref().is_some_and(|drawn| drawn.named.shape == *shape)
    }

    /// The shape that the item waits for: the one it wants, or the one that it gave up.
    pub fn waits_for(&self) -> Option<&S> {
        if let Want::Shape(named) | Want::GaveUp(named) = &self.want {
            Some(&named.shape)
        } else {
            None
        }
    }

    /// The shapes that the lane needs on the graphics card.
    pub fn on_card(&self) -> impl Iterator<Item = &S> {
        let draws = self.draws.iter().filter(|_| self.kind != Kind::Measure);
        draws.chain(self.seen.iter()).map(|drawn| &drawn.named.shape)
    }

    pub fn holds(&self, shape: &S) -> bool {
        self.on_card().any(|held| held == shape)
    }

    /// A look was taken. It named a shape, or came to an error. `building` is the shape that a build runs for.
    pub fn looked(&mut self, answer: Option<Named<S, B>>, standing: Standing, building: Option<&S>) {
        let Some(named) = answer else {
            self.turn += 1;
            self.want = Want::Nothing;
            self.blank();
            return;
        };
        if !self.wanted().is_some_and(|before| before.shape == named.shape) {
            self.turn += 1;
        }
        let standing = self.standing(&named.shape, standing);
        self.want = Want::Shape(named.clone());
        if building.is_some_and(|shape| *shape == named.shape) {
            self.asked = Some(Drawn { named: named.clone(), turn: self.turn });
        }
        if standing == Standing::Lost && !self.is_drawn(&named.shape) {
            self.want = Want::Lost(named);
            self.blank();
        } else if standing == Standing::Built || self.is_drawn(&named.shape) {
            self.draw(Drawn { named, turn: self.turn });
        }
    }

    /// A build begins. The lane remembers whether its item wants the shape.
    pub fn begins(&mut self, shape: &S) {
        let turn = self.turn;
        self.asked = match self.wanted() {
            Some(named) if named.shape == *shape => Some(Drawn { named: named.clone(), turn }),
            _ => None,
        };
    }

    /// The build of `shape` ended, and `outcome` is how that shape stands now. When something of it is still missing, the
    /// build was stopped or ran short of memory. `standing` is how the shape that the item wants, or gave up, stands.
    pub fn build_ended(&mut self, shape: &S, outcome: Standing, standing: Standing) {
        let asked = self.asked.take();
        if let Want::GaveUp(named) = self.want.clone() {
            if self.standing(&named.shape, standing) == Standing::Built {
                self.want = Want::Shape(named);
                self.turn += 1;
            }
        }
        if let Some(named) = self.wanted().cloned() {
            let standing = self.standing(&named.shape, standing);
            if standing == Standing::Built || self.is_drawn(&named.shape) {
                self.draw(Drawn { named, turn: self.turn });
                return;
            }
            if standing == Standing::Lost {
                self.want = Want::Lost(named);
                self.turn += 1;
                self.blank();
            } else if outcome == Standing::Missing && named.shape == *shape {
                self.want = Want::GaveUp(named);
                self.turn += 1;
                self.blank();
            }
        }
        // A shape that keeps changing faster than it can be built is still seen to change.
        if let (Some(asked), Standing::Built, Kind::Screen) = (asked, outcome, self.kind) {
            if self.draws.as_ref().is_none_or(|drawn| drawn.turn < asked.turn) {
                self.draw(asked);
            }
        }
    }

    /// The graphics card has no room for a shape. The lane goes back to the newest that can still be seen.
    pub fn refused(&mut self, shape: &S) {
        if self.kind == Kind::Measure {
            return;
        }
        if let Some(named) = self.wanted().filter(|named| named.shape == *shape).cloned() {
            self.want = Want::Refused(named);
            self.turn += 1;
            self.blank();
        }
        self.gone(shape);
        if self.is_drawn(shape) {
            let mut newest: Option<Drawn<S, B>> = None;
            for seen in self.seen.iter() {
                if newest.as_ref().is_none_or(|newest| newest.turn < seen.turn) {
                    newest = Some(seen.clone());
                }
            }
            if let Some(newest) = &newest {
                self.gone(&newest.named.shape);
            }
            self.draws = newest;
        }
    }

    /// An earlier shape cannot be seen any more, or was replaced while it waited for a fade to end.
    pub fn gone(&mut self, shape: &S) {
        let mut left = List::new();
        self.seen.iter().filter(|seen| seen.named.shape != *shape).for_each(|seen| left.push(seen.clone()));
        self.seen = left;
    }

    /// How a shape stands for this lane. What it still shows is on the graphics card, so it is built.
    fn standing(&self, shape: &S, standing: Standing) -> Standing {
        if self.holds(shape) {
            Standing::Built
        } else {
            standing
        }
    }

    /// Takes a shape. What was drawn stays in the list until the surface says that it cannot be seen any more.
    fn draw(&mut self, next: Drawn<S, B>) {
        if self.kind == Kind::Screen && !self.is_drawn(&next.named.shape) {
            if let Some(before) = self.draws.take() {
                self.gone(&before.named.shape);
                self.seen.push(before);
            }
        }
        self.gone(&next.named.shape);
        self.draws = Some(next);
    }

    /// The item has no shape. A picture shows none for it, and the screen keeps the last one.
    fn blank(&mut self) {
        if self.kind != Kind::Screen {
            self.draws = None;
        }
    }
}

/// What a lane needs the worker for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Need {
    Nothing,
    Look,
    Build,
}

/// The place of the lane, among those that need a job, for which one was begun longest ago. `served` counts jobs, and a
/// lane that has had none counts from when it was made.
pub fn next_in_turn(lanes: impl Iterator<Item = (Need, u64)>) -> Option<usize> {
    let mut next: Option<(usize, u64)> = None;
    for (place, (need, served)) in lanes.enumerate() {
        if need != Need::Nothing && next.is_none_or(|(_, first)| served < first) {
            next = Some((place, served));
        }
    }
    next.map(|(place, _)| place)
}
