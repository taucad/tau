//! What has to hold after every step. The names in quotes are properties of `specs/scene`.

use std::collections::BTreeSet;

use crate::scene::*;
use crate::world::{meshes, says, State, World, MESHES};

/// The surface and the item of a lane.
type Name = (u8, u8);

fn lanes(surfaces: &Surfaces<World>) -> impl Iterator<Item = (Name, &Placed<World>)> {
    surfaces
        .surfaces
        .iter()
        .flat_map(|surface| surface.items.iter().map(|placed| ((surface.name, placed.watched.item), placed)))
}

fn stands(surfaces: &Surfaces<World>, world: &World, shape: u8) -> Standing {
    let of: Vec<Mesh> = meshes(shape)
        .into_iter()
        .map(|mesh| if surfaces.card.contains(&mesh) { Mesh::Here } else { world.mesh(&mesh) })
        .collect();
    if of.contains(&Mesh::Failed) {
        Standing::Lost
    } else if of.contains(&Mesh::Missing) {
        Standing::Missing
    } else {
        Standing::Built
    }
}

fn needs_look(placed: &Placed<World>, surface: u8, world: &World) -> bool {
    placed.watched.needs_look(|register| world.value(&surface, register))
}

fn needs_job(placed: &Placed<World>, surface: u8, world: &World) -> bool {
    needs_look(placed, surface, world) || placed.lane.needs_build()
}

macro_rules! check {
    ($holds:expr, $name:literal) => {
        if !$holds {
            return Err($name.to_owned());
        }
    };
}

/// Takes the step and answers the state after it, or what does not hold there.
pub fn step(before: &State, happened: Happened<World>, mut world: World) -> Result<State, String> {
    let mut surfaces = before.surfaces.clone();
    let ends = matches!(happened, Happened::LookEnded(_) | Happened::BuildEnded | Happened::ExportEnded);
    let runs_on = surfaces.job.is_some() && !ends;
    let built = match &surfaces.job {
        Some(Job::Build { shape }) if ends => Some(*shape),
        _ => None,
    };
    let looked = match &surfaces.job {
        Some(Job::Look { surface, item }) if ends => Some((*surface, *item)),
        _ => None,
    };
    let mut names: Vec<u8> = surfaces.surfaces.iter().map(|surface| surface.name).collect();
    match &happened {
        Happened::Made(name, _) => names.push(*name),
        Happened::Gone(name) => names.retain(|other| other != name),
        _ => {}
    }
    let order = surfaces.step(happened, &mut world);
    check!(surfaces.surfaces.iter().map(|surface| surface.name).eq(names), "The surfaces are those that were made");
    check!(world.room.is_none(), "The store was not asked to make room");

    check_card(&surfaces, &world)?;
    // What came from elsewhere is noticed when a build ends or a job would be begun for it, so not later than when the
    // worker rests.
    check_lanes(&surfaces, &world, world.arrives && surfaces.job.is_some())?;
    if built.is_some_and(|shape| stands(&before.surfaces, &world, shape) == Standing::Built) {
        for (name, placed) in lanes(&before.surfaces).filter(|(_, placed)| placed.lane.kind == Kind::Screen) {
            let shows = lanes(&surfaces).any(|(other, placed)| other == name && placed.lane.draws.is_some());
            let waits = placed.lane.draws.is_none() && world.asked.contains(&name);
            check!(!waits || shows, "`EveryBuildShows`");
        }
    }
    check!(order.is_some() == (!runs_on && surfaces.job.is_some()), "A job is given out when it begins, and once");
    let waits =
        !surfaces.exports.is_empty() || lanes(&surfaces).any(|(name, placed)| needs_job(placed, name.0, &world));
    check!(surfaces.job.is_some() || !waits, "`WorksWhenNeeded`");
    if let Some(order) = &order {
        check_order(before, &surfaces, &world, order, looked)?;
    }

    if !runs_on {
        world.asked.clear();
    }
    if let Some(Job::Build { shape }) = &surfaces.job {
        let wants = lanes(&surfaces).filter(|(_, placed)| placed.lane.wanted().is_some_and(|named| named.shape == *shape));
        world.asked.extend(wants.map(|(name, _)| name));
    }
    world.asked.sort_unstable();
    world.asked.dedup();

    // Only the boxes of what is drawn count, so that the states are few. The app keeps them all.
    for surface in 0..world.boxes.len() {
        let drawn = lanes(&surfaces).filter(|(name, _)| usize::from(name.0) == surface);
        let shapes = drawn.filter_map(|(_, placed)| placed.lane.draws.as_ref().map(|drawn| drawn.named.shape));
        world.boxes[surface] &= shapes.fold(0, |all, shape| all | shape);
    }
    if let Some(Order::Look { surface, .. }) = order {
        world.looks_at = world.values[usize::from(surface)];
    } else if !matches!(surfaces.job, Some(Job::Look { .. })) {
        world.looks_at = 0;
    }
    Ok(in_order(State { surfaces, world }))
}

fn check_card(surfaces: &Surfaces<World>, world: &World) -> Result<(), String> {
    for mesh in 0..MESHES {
        let is_held =
            lanes(surfaces).any(|(_, placed)| placed.lane.on_card().any(|shape| meshes(*shape).contains(&mesh)));
        let is_there = surfaces.card.contains(&mesh);
        let is_relied = surfaces.relied.contains(&mesh);
        check!(is_there == world.card.contains(&mesh), "The step knows what is on the graphics card");
        check!(!is_held || is_there, "`DrawnIsHeld`");
        check!(!is_there || is_held || is_relied, "`CardIsLean`");
        check!(!is_relied || (is_there && surfaces.job.is_some()), "Only a running job relies on a mesh");
    }
    Ok(())
}

fn check_lanes(surfaces: &Surfaces<World>, world: &World, came: bool) -> Result<(), String> {
    for surface in &surfaces.surfaces {
        let items: Vec<u8> = surface.items.iter().map(|placed| placed.watched.item).collect();
        check!(items == world.items(&surface.name), "`NothingElseIsDrawn`");
    }
    for ((surface, item), placed) in lanes(surfaces) {
        let lane = &placed.lane;
        check!(placed.place == world.place(&surface, &item), "`PlacementIsCurrent`");
        check!(
            !needs_look(placed, surface, world) || world.check(&surface, &item).is_none(),
            "Nothing waits for a look that the store answers"
        );
        // What an item wants is what its last look said, beside the shape too.
        let wants = match &lane.want {
            Want::Shape(named) | Want::Lost(named) | Want::GaveUp(named) | Want::Refused(named) => Some(*named),
            Want::Unknown | Want::Nothing => None,
        };
        let said = placed.watched.read.as_ref().and_then(|read| says(read[0].1, item));
        check!(wants == said, "An item wants what its last look said");
        if let (Some(wanted), Some(drawn)) = (lane.wanted(), &lane.draws) {
            check!(
                drawn.named.shape != wanted.shape || drawn.named == *wanted,
                "What stands beside a shape is current"
            );
        }
        if let (true, Some(wanted)) = (lane.needs_build(), lane.wanted()) {
            check!(came || stands(surfaces, world, wanted.shape) == Standing::Missing, "`ShowsWhatIsHeld`");
        }
        if let Want::GaveUp(named) = &lane.want {
            let is_there = stands(surfaces, world, named.shape) == Standing::Built;
            check!(world.arrives || !is_there, "A shape that was completed is taken");
        }
        if let (Kind::Measure, Some(drawn)) = (lane.kind, &lane.draws) {
            let boxes = world.boxes[usize::from(surface)];
            check!(drawn.named.shape & !boxes == 0, "A camera that draws nothing has the boxes of its shapes");
        }
        if lane.kind != Kind::Screen {
            check!(lane.seen.is_empty(), "A camera does not morph");
            check!(
                lane.wanted().is_some() || lane.draws.is_none(),
                "A camera draws nothing for an item without a shape"
            );
        }
        let is_looked_at =
            matches!(&surfaces.job, Some(Job::Look { surface: s, item: i }) if (*s, *i) == (surface, item));
        check!(!placed.watched.looking || is_looked_at, "Only the running look is in progress");
        let is_built =
            |asked: &Drawn<u8, u8>| matches!(&surfaces.job, Some(Job::Build { shape }) if *shape == asked.named.shape);
        check!(lane.asked.iter().all(is_built), "Only the running build is remembered");
    }
    Ok(())
}

/// The job that begins: a build that follows its look, or the one that has waited longest.
fn check_order(
    before: &State,
    surfaces: &Surfaces<World>,
    world: &World,
    order: &Order<World>,
    looked: Option<Name>,
) -> Result<(), String> {
    let of = match order {
        Order::Look { surface, item } | Order::Build { surface, item, .. } => Some((*surface, *item)),
        Order::Export(_) => None,
    };
    let is_build = matches!(order, Order::Build { .. });
    if let Order::Build { shape, lacks, .. } = order {
        check!(!lacks.is_empty(), "`NoEmptyBuild`");
        let is_lacking = |mesh: &u8| {
            meshes(*shape).contains(mesh) && !surfaces.card.contains(mesh) && world.mesh(mesh) == Mesh::Missing
        };
        check!(lacks.iter().all(is_lacking), "`BuiltOnce`");
    }
    let must_follow = lanes(surfaces).any(|(name, placed)| Some(name) == looked && placed.lane.needs_build());
    if must_follow {
        check!(is_build && of == looked, "`BuildFollowsItsLook`");
        return Ok(());
    }
    // A new lane, or an export just asked for, has waited least.
    let since = |name: Name| {
        lanes(&before.surfaces).find(|(other, _)| *other == name).map_or(u64::MAX, |(_, placed)| placed.served)
    };
    let export = before.surfaces.exports.first().map_or(u64::MAX, |(_, asked)| *asked);
    let waited = of.map_or(export, since);
    for (name, placed) in lanes(surfaces).filter(|(name, _)| Some(*name) != of) {
        check!(!needs_job(placed, name.0, world) || waited <= since(name), "`PassedOverOnce`");
    }
    check!(surfaces.exports.is_empty() || waited <= export, "An export takes its turn");
    if let Some((_, served)) = lanes(surfaces).find(|(name, _)| Some(*name) == of) {
        let is_last = lanes(surfaces).all(|(name, placed)| Some(name) == of || placed.served < served.served);
        check!(is_last, "Whoever was served waits longest for the next");
    }
    Ok(())
}

/// Puts the place that a number has among `all` where the number was.
fn rank(all: Vec<u64>) -> impl Fn(&mut u64) {
    let all = BTreeSet::from_iter(all);
    move |count| *count = all.range(..=*count).count() as u64
}

/// The same state with counters that say only what came before what, and lists that no rule reads the order of sorted.
fn in_order(mut state: State) -> State {
    let surfaces = &mut state.surfaces;
    let mut counts: Vec<u64> = lanes(surfaces).map(|(_, placed)| placed.served).collect();
    counts.extend(surfaces.exports.iter().map(|(_, asked)| *asked));
    let place = rank(counts);
    surfaces.exports.iter_mut().for_each(|(_, asked)| place(asked));
    for placed in surfaces.surfaces.iter_mut().flat_map(|surface| surface.items.iter_mut()) {
        place(&mut placed.served);
        let Lane { draws, seen, asked, turn, .. } = &mut placed.lane;
        let mut turns: Vec<u64> = draws.iter().chain(seen.iter()).chain(asked.iter()).map(|drawn| drawn.turn).collect();
        turns.push(*turn);
        let place = rank(turns);
        draws.iter_mut().chain(seen.iter_mut()).chain(asked.iter_mut()).for_each(|drawn| place(&mut drawn.turn));
        place(turn);
        seen.sort_by_key(|drawn| drawn.turn);
    }
    // Nothing counts from later than now.
    place(&mut surfaces.clock);
    surfaces.card.sort_unstable();
    surfaces.went.sort_by_key(|(surface, item, _)| (*surface, *item));
    surfaces.relied.sort_unstable();
    state.world.card.sort_unstable();
    state
}
