//! A flow for the graphics processor: the engine's record of it as the lists of bytes that `App/Analysis/Metal/Flow.metal`
//! reads, and the box in the wind that is timed in Settings. Who asks for it is `field_help.rs`.
//!
//! Nothing here decides: `flow_places.rs` says which links are whose, and this lays the lists out.

use std::sync::Arc;

use rev_zero_analysis::{
    Mesh,
    flow::{AIR, Record, Stream},
};

use crate::{
    field_help::{FieldHelp, FieldStop, streamed},
    field_passes::all_within,
    field_work::FieldProblem,
    flow_places::{PLAIN, SOLID, rows_fit, share_out},
};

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

/// How hard the air outside an open side pulls, as in `rev_zero_analysis::flow`.
const PULL: f32 = 0.3;

/// A box of 0.1 m in a wind of 15 m/s, face on, for the timing in Settings. Without `help` on the processor alone.
#[uniffi::export]
pub fn flow_bench(help: Option<Arc<dyn FieldHelp>>, stop: Arc<FieldStop>) -> Result<FlowAnswer, FieldProblem> {
    let stream = Stream { part: &block(), fluid: AIR, speed: [15.0, 0.0, 0.0], sharp: true, cubes: 260_000 };
    let s = streamed(&stream, help.as_ref(), &stop.0)?;
    Ok(FlowAnswer {
        cubes: s.grid.cells.iter().map(|n| u64::from(*n)).product(),
        steps: s.steps,
        has_settled: s.settled,
        drag: s.drag.to_vec(),
        coefficient: s.coefficient,
        unaccounted: s.unaccounted[0],
    })
}

fn block() -> Mesh {
    let points = (0..8).map(|c| [c & 1, c >> 1 & 1, c >> 2 & 1].map(|x| f64::from(x) * 0.1)).collect();
    let quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    Mesh { points, triangles: quads.iter().flat_map(|[a, b, c, d]| [[*a, *b, *c], [*a, *c, *d]]).collect() }
}

fn refused(reason: &str) -> FieldProblem {
    FieldProblem::Refused { reason: reason.into() }
}

/// Numbers one after the other, whole or not.
fn bytes<const N: usize>(list: impl Iterator<Item = [u8; N]>) -> Vec<u8> {
    list.flatten().collect()
}

/// They are checked, because the graphics processor reads whatever place it is told.
pub(crate) fn flow_lists(r: &Record) -> Result<FlowLists, FieldProblem> {
    let [nx, ny, nz] = r.size;
    let (cubes, places) = (nx * ny * nz, nx * ny * nz * 19);
    let from: Vec<u32> = r.links.iter().flat_map(|l| l.from).collect();
    let at: Vec<u32> = r.links.iter().map(|l| l.at.into()).collect();
    let sound = places < SOLID as usize
        && r.size.iter().all(|n| *n > 1)
        && r.free.len() == cubes
        && r.now.len() == places
        && r.rows.len() == ny * nz + 1
        && rows_fit(&r.rows, nx, &at)
        && r.links.iter().all(|l| l.way < 19)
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
    let mut whose = vec![PLAIN; at.len() + 1];
    share_out(&r.rows, nx, &at, &mut first, &mut whose);
    for (cube, l) in whose.iter().zip(r.links) {
        link(*cube, l.way.into(), l.from, [l.mix[0], l.mix[1], l.add]);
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
