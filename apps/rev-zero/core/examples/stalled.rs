//! Plants calls that never end in OpenCascade, on every thread that it has, and holds what everybody else is told and how
//! long that takes against the rules of `protocol/lane.rs`. The rules are proved. This is for the code that carries them out.
//!
//! `cargo run --release --features replicad --example stalled`

use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use rev_zero_core::{Engine, EngineError, ProjectFile, allow_kernel_calls, for_person, stalled_call};

type Error = Box<dyn std::error::Error>;

/// How long a call may take here, and how long it may go on after it was told to stop. The times leave room for a simulator
/// on a busy Mac.
const ALLOWED: Duration = Duration::from_secs(10);
const GRACE: Duration = Duration::from_secs(10);
const SOON: Duration = Duration::from_secs(3);

fn ball(radius: f64) -> String {
    format!("import {{ makeBox, makeSphere }} from 'replicad';\nexport default () => makeBox([0, 0, 0], [40, 40, 40]).cut(makeSphere({radius}));\n")
}

/// Asks often enough whether it is to stop, and does not end by itself for a long while.
const SLOW: &str = "import { makeBox, makeSphere } from 'replicad';\nexport default () => { let last = makeBox([0, 0, 0], [9, 9, 9]); for (let i = 1; i < 1e6; i++) last = makeBox([0, 0, 0], [9, 9, 9 + i / 1e3]).cut(makeSphere(5)); return last; };\n";

fn engine(text: &str) -> Engine {
    let engine = Engine::new(64 << 20, None);
    engine.set_entry("main.ts".to_owned());
    engine.set_files(vec![ProjectFile { path: "main.ts".to_owned(), bytes: Some(text.as_bytes().to_vec()) }]);
    engine
}

/// How many triangles the model has.
fn built(engine: &Engine, text: &str) -> Result<usize, EngineError> {
    let build = engine.build(text.to_owned(), Vec::new(), Vec::new())?;
    Ok(build.instances.iter().filter_map(|it| engine.take_mesh(it.mesh_key)).map(|mesh| mesh.indices.len() / 3).sum())
}

fn within(what: &str, began: Instant, least: Duration, most: Duration) -> Result<(), Error> {
    let took = began.elapsed();
    println!("{:>7.2} s  {what}", took.as_secs_f64());
    if took < least || took > most { Err(format!("{what}: not between {least:?} and {most:?}").into()) } else { Ok(()) }
}

fn expect(what: &str, is_so: bool) -> Result<(), Error> {
    if is_so { Ok(()) } else { Err(what.to_owned().into()) }
}

/// A call that never ends, on a thread of its own, once it is inside.
fn stall(name: &'static str) -> mpsc::Receiver<(String, Duration)> {
    let (tell, told) = mpsc::channel();
    thread::spawn(move || {
        let began = Instant::now();
        let said = stalled_call(name);
        let _ = tell.send((said, began.elapsed()));
    });
    thread::sleep(Duration::from_millis(300));
    told
}

fn run() -> Result<(), Error> {
    let first = engine(&ball(20.0));
    let triangles = built(&first, &ball(20.0))?;
    expect("the model has no triangles", triangles > 0)?;
    allow_kernel_calls(ALLOWED.as_millis() as u32);

    // The person's work goes before other work that listens.
    let slow = thread::spawn(|| built(&engine(SLOW), SLOW));
    thread::sleep(Duration::from_millis(500));
    let began = Instant::now();
    for_person(|| built(&engine(&ball(21.0)), &ball(21.0)))?;
    within("what the person sees is built although other work runs", began, Duration::ZERO, ALLOWED / 2)?;
    let said = slow.join().map_err(|_| "the slow model panicked")?;
    println!("           the slow work: {said:?}");
    expect("slow work was not ended", said.is_err_and(|error| error.to_string().contains("longer than 10 seconds")))?;

    // One that does not listen is left behind.
    let told = stall("first");
    let began = Instant::now();
    drop(engine(&ball(22.0)));
    first.clear();
    within("what is let go of waits for nobody", began, Duration::ZERO, SOON)?;
    let count = built(&engine(&ball(23.0)), &ball(23.0))?;
    within("another model is built although a call never ends", began, ALLOWED, ALLOWED + GRACE + 4 * SOON)?;
    expect("the other model has no triangles", count > 0)?;
    let (said, took) = told.recv_timeout(SOON)?;
    println!("{:>7.2} s  whoever asked for that call is told: {said}", took.as_secs_f64());
    expect("whoever asked is not told", said.contains("longer than 20 seconds"))?;

    let began = Instant::now();
    let said = stalled_call("first");
    within("the same is not begun again", began, Duration::ZERO, SOON)?;
    expect("the same was begun again", said.contains("not tried again"))?;
    expect("the first model is another now", built(&first, &ball(20.0))? == triangles)?;

    // Three of them, and OpenCascade is given up until the next launch.
    for name in ["second", "third"] {
        stall(name).recv_timeout(ALLOWED + GRACE + 4 * SOON)?;
    }
    let began = Instant::now();
    let said = built(&engine(&ball(24.0)), &ball(24.0)).err().map(|error| error.to_string()).unwrap_or_default();
    within(&format!("after the third everybody is told at once: {said}"), began, Duration::ZERO, SOON)?;
    expect("it does not say what helps", said.contains("open it again"))
}

fn main() {
    let done = run();
    if let Err(error) = &done {
        println!("FAILED: {error}");
    }
    // That this comes to an end is part of what is looked at: threads that never end must not keep a closed app open.
    std::process::exit(i32::from(done.is_err()));
}
