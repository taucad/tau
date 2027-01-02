//! Proofs, not tests: each harness covers every state and event of its types.
//!
//! The protocol is included by path, so what is proved is the shipped source and
//! there is no second copy to fall out of date. Each machine is proved by
//! induction: the invariant holds at the start, and one step from *any* state that
//! satisfies it leads to another that does. That covers runs of every length.
//!
//! Three proofs name MiniSat, which answers them in less than half the time of Kani's usual solver.
//!
//! The tree of agents is left out of a plain `cargo kani`: its proofs take minutes, and `scripts/agents.sh` runs them, with those of
//! its clock (`due`).
//! So is the scene, which `scripts/scene.sh` runs, and the parts warehouse, which `scripts/warehouse.sh` runs.

#![cfg(kani)]
#![allow(dead_code)]

#[path = "../../src/claims/bounds.rs"]
mod claims_bounds;
#[path = "../../src/claims/outcome.rs"]
mod claims_outcome;
#[path = "../../analysis/src/rules.rs"]
mod analysis;
#[path = "../../analysis/src/flow"]
mod flow {
    pub mod exchange;
    pub mod plan;
    pub mod rules;
    pub mod water;
}
#[path = "../../link/src"]
mod bench {
    pub mod app;
    pub mod board;
    pub mod frame;
    pub mod hmac;
    pub mod session;
    pub mod table;
    pub mod take;
    pub mod uf2;
}
#[path = "../../src/cubes.rs"]
mod cubes;
#[path = "../../src/heat/rules.rs"]
mod heat_rules;
#[path = "../../src/study/rules.rs"]
mod study_rules;
#[path = "../../src/electric/rules.rs"]
mod electric;
#[path = "../../src/electronics/driven/rules.rs"]
mod driven_rules;
#[path = "../../src/electronics/program/reach.rs"]
mod electronics_reach;
#[path = "../../src/electronics/usd/rules.rs"]
mod electronics_rules;
#[path = "../../src/field_passes.rs"]
mod field_passes;
#[path = "../../src/flow_places.rs"]
mod flow_places;
#[path = "../../src/lines.rs"]
mod lines;
#[path = "../../analysis/src/look.rs"]
mod look;
#[path = "../../src/materials/mod.rs"]
mod materials;
#[path = "../../src/measure.rs"]
mod measure;
#[path = "../../solidgrad/src/rules.rs"]
mod solidgrad_kept;
mod measures;
mod routing;
mod solidgrad_rules;
#[path = "../../replicad/src/moves_rules.rs"]
mod moves;
#[path = "../../src/faces/around.rs"]
mod around;
#[path = "../../src/faces/edge.rs"]
mod edge;
#[path = "../../src/faces/near.rs"]
mod near;
#[path = "../../physics/src/rules.rs"]
mod physics_rules;
#[path = "../../src/protocol/mod.rs"]
mod protocol;
#[path = "../../src/trial_host/halves.rs"]
mod halves;
#[path = "../../src/usd/skin.rs"]
mod skin;
#[path = "../../src/world/drive.rs"]
mod drive;
#[path = "../../src/laws/mod.rs"]
mod laws;
#[path = "../../examples/physics/verdict.rs"]
mod verdict;
#[path = "../../src/reuse.rs"]
mod reuse;
#[path = "../../src/solids/rules.rs"]
mod solids;

mod action;
mod adjust;
#[cfg(feature = "agents")]
mod agents;
#[cfg(feature = "agents")]
mod due;
mod aim;
mod answering;
mod arranging;
mod arrive;
mod analysis_proofs;
mod flow_proofs;
mod finishing;
mod flowing;
mod artifacts;
mod away;
mod bar;
mod attempt;
mod beat;
mod behind;
mod belonging;
#[cfg(feature = "circuits")]
mod bench_link;
// `bench` is the link's own source, above.
#[cfg(feature = "circuits")]
#[path = "bench.rs"]
mod bench_rule;
mod bom_list;
mod bom_name;
mod bom_say;
mod bom_stock;
mod bom_table;
mod books;
mod briefs;
mod bringing;
mod builds;
mod check;
mod check_look;
mod check_row;
mod checks_file;
mod choice;
#[cfg(feature = "circuits")]
mod circuit;
#[cfg(feature = "circuits")]
mod circuit_script;
#[cfg(feature = "circuits")]
mod circuit_study;
#[cfg(feature = "circuits")]
mod circuit_tests;
mod claims;
mod closing;
mod columns;
mod command;
mod compare;
mod composer;
mod consent;
mod context;
mod credit;
mod cubes_proofs;
mod design;
mod way;
mod drive_proofs;
mod laws_proofs;
mod dictate;
mod electric_proofs;
#[cfg(feature = "circuits")]
mod driven;
#[cfg(feature = "circuits")]
mod electronics_usd;
mod faces;
mod failing;
#[cfg(feature = "circuits")]
mod faults;
mod facts;
mod field_passes_proofs;
mod field_run;
mod flow_places_proofs;
mod follow;
mod gather;
mod github;
mod glide;
mod glow;
mod heat;
#[cfg(feature = "circuits")]
mod inrush;
mod install;
mod keep;
mod kernel;
mod knowing;
mod landings;
#[cfg(feature = "agents")]
mod lane;
mod fine;
mod halves_proofs;
mod legend;
mod letting_go;
#[cfg(feature = "circuits")]
mod library;
mod lift;
mod limits;
mod lineage;
mod link;
mod linkage;
mod literals;
mod listing;
mod send;
mod lines_proofs;
mod agree;
mod maker;
mod materials_proofs;
mod measure_proofs;
#[path = "../../src/kernel_times.rs"]
mod kernel_times;
mod kernel_times_proofs;
mod look_proofs;
mod memory;
mod merging;
mod notice;
mod offer;
mod opens;
mod owning;
mod pack;
mod page_rows;
mod pages;
#[cfg(feature = "warehouse")]
mod part_bom;
#[cfg(feature = "warehouse")]
mod part_datasheet;
#[cfg(feature = "warehouse")]
mod part_door;
#[cfg(feature = "warehouse")]
mod part_guard;
#[cfg(feature = "warehouse")]
mod part_json;
#[cfg(feature = "warehouse")]
mod part_lock;
#[cfg(feature = "warehouse")]
mod part_meet;
#[cfg(feature = "warehouse")]
mod part_model;
#[cfg(feature = "warehouse")]
mod part_page;
#[cfg(feature = "warehouse")]
mod part_pieces;
#[cfg(feature = "warehouse")]
mod part_pin;
#[cfg(feature = "warehouse")]
mod part_plan;
#[cfg(feature = "warehouse")]
mod part_seal;
#[cfg(feature = "warehouse")]
mod part_search;
mod partners;
mod pick;
mod pasting;
mod physics;
mod question;
mod model_memory;
mod moves_proofs;
mod placing;
#[cfg(feature = "circuits")]
mod pin_current;
mod pointer;
mod pour;
mod previews;
mod reaching;
mod recall;
mod recounting;
mod refusal;
mod remedy;
mod report;
mod remember;
mod replay;
mod resolving;
mod resting;
mod reuse_proofs;
mod room;
mod roster;
mod rows;
mod said;
mod saving;
#[cfg(feature = "scene")]
mod scene;
mod sessions;
mod shade;
mod sharing;
mod sharpness;
mod sign_in;
mod skin_proofs;
mod slideshow;
mod softs;
mod solids_proofs;
mod spacing;
mod spin;
mod status;
mod contact;
mod whole;
mod why;
mod seek;
mod steps;
mod storage;
mod strength;
mod switching;
mod study;
mod study_end;
mod study_places;
mod style;
mod table;
mod talk;
mod tap;
mod tendons;
mod teamwork;
mod timber;
mod tooling;
mod top_rows;
mod touch;
mod trail;
mod trial;
mod turns;
mod usage;
mod verdict_proofs;
mod typed;
mod units;
mod verify;
mod verify_page;
mod visit;
mod weight;
mod wire;
#[cfg(feature = "circuits")]
mod wiring;
#[cfg(feature = "circuits")]
mod wiring_rules;
mod bubbles;
mod signatures;
mod excerpt;
mod formulas;
mod forward;
mod grasp;
mod hand;

// How a part is best made.
#[path = "../../analysis/src/lighter_rules.rs"]
mod lighter;
mod lighter_proofs;
#[path = "../../analysis/src/printed_rules.rs"]
mod printed;
mod printed_proofs;
#[path = "../../analysis/src/size_rules.rs"]
mod size;
mod size_proofs;

fn any_below(limit: usize) -> usize {
    let value = kani::any();
    kani::assume(value < limit);
    value
}
