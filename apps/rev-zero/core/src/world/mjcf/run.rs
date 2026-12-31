//! A written world in the solver. Nothing here decides: it hands over what was written.

use std::sync::Arc;

use super::Mjcf;
use crate::physics::{self, Place, Refusal, Simulation};
use crate::world::Pose;

impl Mjcf {
    /// Stands it up, with what keyframes move on its way.
    ///
    /// # Errors
    /// When the solver refuses the text.
    pub fn stand(self) -> Result<Simulation, Refusal> {
        let Self { text, files, ties, moved } = self;
        let mut simulation = Simulation::new(&physics::Mjcf { text, files, ties })?;
        for (name, start, course) in moved {
            let index = simulation.bodies().iter().position(|own| *own == name);
            let index = index.ok_or_else(|| Refusal(format!("“{name}” is lost to the solver")))?;
            let place = move |time| {
                let Pose { at, turn } = start.after(&course.at(time));
                Place { at, turn }
            };
            simulation.lead(index, Arc::new(place))?;
        }
        Ok(simulation)
    }
}
