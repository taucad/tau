//! A flow for a runner that nobody waits for: the app asks what to do next, does the steps on the graphics processor and
//! hands back what the links felt (`App/Analysis/Metal/FlowRunner.swift`). Whether the drag has settled is judged here.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use rev_zero_analysis::{
    Mesh, Stop,
    flow::{AIR, Record, Stream, Streamed, Streaming},
};

use crate::{field_passes::all_within, field_work::FieldProblem};

/// An open side of the box, one cube deep.
#[derive(uniffi::Record)]
pub struct FlowSide {
    /// One `End` of Flow.h.
    pub end: Vec<u8>,
    /// How fast the air outside goes, three numbers for each place.
    pub outside: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// What a step needs, each list as the bytes that Flow.metal reads.
#[derive(uniffi::Record)]
pub struct FlowLists {
    pub size: Vec<u32>,
    /// Sorted by cube, with one of no cube at the end.
    pub links: Vec<u8>,
    /// For each cube its first link, or that it has none, or that it is solid.
    pub first: Vec<u8>,
    pub air: Vec<u8>,
    pub sides: Vec<FlowSide>,
    /// Where the flow begins, four bytes a number.
    pub now: Vec<u8>,
}

/// So many steps to do next.
#[derive(uniffi::Record)]
pub struct FlowBatch {
    pub steps: u32,
    /// They count towards the answer and need four bytes a number. Before that two will do.
    pub is_exact: bool,
}

#[derive(uniffi::Record)]
pub struct FlowAnswer {
    pub cubes: u64,
    pub steps: u64,
    pub has_settled: bool,
    /// In newtons: lowest, worked out, highest.
    pub drag: Vec<f64>,
    pub coefficient: f64,
    /// Drag that the air did not lose, as a share of it. Far above 0.01, the state is not to be believed.
    pub unaccounted: f64,
}

/// One flow, from its beginning to its answer.
#[derive(uniffi::Object)]
pub struct FlowWork {
    run: Mutex<Option<Streaming>>,
}

/// In `first`, see Flow.h.
const SOLID: u32 = u32::MAX - 1;
const PLAIN: u32 = u32::MAX;
/// How hard the air outside an open side pulls, as in `rev_zero_analysis::flow`.
const PULL: f32 = 0.3;

#[uniffi::export]
impl FlowWork {
    /// The lists for the graphics processor. They are checked, because it reads whatever place it is told.
    pub fn lists(&self) -> Result<FlowLists, FieldProblem> {
        held(&self.run).as_ref().ok_or_else(|| refused("the flow is over")).and_then(|run| lists(&run.record()))
    }

    /// Nothing once it is done.
    pub fn next(&self) -> Option<FlowBatch> {
        held(&self.run).as_ref()?.next().map(|b| FlowBatch { steps: b.steps, is_exact: b.exact })
    }

    pub fn take(&self, steps: u32, felt: Vec<u8>) -> Result<(), FieldProblem> {
        if let Some(run) = held(&self.run).as_mut() {
            run.take(steps, &numbers(&felt))?;
        }
        Ok(())
    }

    /// The answer, from the state after the last batch. It ends the flow.
    pub fn finish(&self, now: Vec<u8>) -> Result<FlowAnswer, FieldProblem> {
        let run = held(&self.run).take().ok_or_else(|| refused("the flow is over"))?;
        Ok(answer(&run.finish(numbers(&now))?))
    }
}

/// A box of 0.1 m in a wind of 15 m/s, face on, for the timing in Settings.
#[uniffi::export]
pub fn flow_bench() -> Result<Arc<FlowWork>, FieldProblem> {
    let part = block();
    Ok(Arc::new(FlowWork { run: Mutex::new(Some(wind(&part).begin()?)) }))
}

/// The same on the processor alone.
#[uniffi::export]
pub fn flow_bench_here() -> Result<FlowAnswer, FieldProblem> {
    let part = block();
    Ok(answer(&wind(&part).run(&Stop::default())?))
}

fn wind(part: &Mesh) -> Stream<'_> {
    Stream { part, fluid: AIR, speed: [15.0, 0.0, 0.0], sharp: true, cubes: 260_000 }
}

fn block() -> Mesh {
    let points = (0..8).map(|c| [c & 1, c >> 1 & 1, c >> 2 & 1].map(|x| f64::from(x) * 0.1)).collect();
    let quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    Mesh { points, triangles: quads.iter().flat_map(|[a, b, c, d]| [[*a, *b, *c], [*a, *c, *d]]).collect() }
}

fn answer(s: &Streamed) -> FlowAnswer {
    FlowAnswer {
        cubes: s.grid.cells.iter().map(|n| u64::from(*n)).product(),
        steps: s.steps,
        has_settled: s.settled,
        drag: s.drag.to_vec(),
        coefficient: s.coefficient,
        unaccounted: s.unaccounted[0],
    }
}

fn refused(reason: &str) -> FieldProblem {
    FieldProblem::Refused { reason: reason.into() }
}

fn held<T>(place: &Mutex<T>) -> MutexGuard<'_, T> {
    place.lock().unwrap_or_else(PoisonError::into_inner)
}

fn numbers(bytes: &[u8]) -> Vec<f32> {
    bytes.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect()
}

/// Numbers one after the other, whole or not.
fn bytes<const N: usize>(list: impl Iterator<Item = [u8; N]>) -> Vec<u8> {
    list.flatten().collect()
}

fn lists(r: &Record) -> Result<FlowLists, FieldProblem> {
    let [nx, ny, nz] = r.size;
    let (cubes, places) = (nx * ny * nz, nx * ny * nz * 19);
    let from: Vec<u32> = r.links.iter().flat_map(|l| l.from).collect();
    let sound = places < SOLID as usize
        && r.size.iter().all(|n| *n > 1)
        && r.free.len() == cubes
        && r.now.len() == places
        && r.rows.len() == ny * nz + 1
        && r.rows.last().is_some_and(|n| *n as usize == r.links.len())
        && r.rows.is_sorted()
        && r.links.iter().all(|l| (l.at as usize) < nx && l.way < 19)
        && all_within(&from, places, false)
        && r.ends.iter().all(|e| e.axis < 3 && e.outside.len() == r.size[(e.axis + 1) % 3] * r.size[(e.axis + 2) % 3]);
    if !sound {
        return Err(refused("the lists for the graphics processor do not fit together"));
    }
    let mut first: Vec<u32> = r.free.iter().map(|free| if *free == 0.0 { SOLID } else { PLAIN }).collect();
    let mut links = Vec::with_capacity((r.links.len() + 1) * 28);
    let mut link = |cube: u32, way: u32, from: [u32; 2], rest: [f32; 3]| {
        links.extend([cube, way, from[0], from[1]].iter().flat_map(|n| n.to_le_bytes()));
        links.extend(rest.iter().flat_map(|n| n.to_le_bytes()));
    };
    for (row, ends) in r.rows.windows(2).enumerate() {
        for n in ends[0]..ends[1] {
            let l = &r.links[n as usize];
            let cube = row * nx + l.at as usize;
            if first[cube] == PLAIN {
                first[cube] = n;
            }
            link(cube as u32, l.way.into(), l.from, [l.mix[0], l.mix[1], l.add]);
        }
    }
    link(PLAIN, 0, [0; 2], [0.0; 3]);
    let sides = r.ends.iter().map(|e| {
        let mut end = bytes([e.axis as u32, e.far.into(), e.speed.into()].iter().map(|n: &u32| n.to_le_bytes()));
        end.extend(PULL.to_le_bytes());
        FlowSide {
            end,
            outside: bytes(e.outside.iter().flatten().map(|x| x.to_le_bytes())),
            width: r.size[(e.axis + 1) % 3] as u32,
            height: r.size[(e.axis + 2) % 3] as u32,
        }
    });
    let mut air = bytes(r.size.iter().map(|n| (*n as u32).to_le_bytes()));
    // 18 times the square root of 2, times the square of Smagorinsky's number.
    air.extend(bytes([r.tau, 25.455_844 * r.whirls * r.whirls, r.push[0], r.push[1], r.push[2]].iter().map(|x| x.to_le_bytes())));
    Ok(FlowLists {
        size: r.size.iter().map(|n| *n as u32).collect(),
        links,
        first: bytes(first.iter().map(|n| n.to_le_bytes())),
        air,
        sides: sides.collect(),
        now: bytes(r.now.iter().map(|x| x.to_le_bytes())),
    })
}
