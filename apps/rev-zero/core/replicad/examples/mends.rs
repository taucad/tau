//! Checks what this crate mends in Replicad and OpenCascade, against what those say themselves another way.
//! `cargo run --release -p rev-zero-replicad --example mends`.
//!
//! What a script asks of these libraries cannot be proved from here, so it is compared: drawings joined, cut and crossed
//! have to be as large as the same done with solids, and a shape has to stay as it is whatever is made from it or after it.

use std::process::ExitCode;

use rev_zero_replicad::{Engine, Error, Program};

/// Pairs of simple drawings, on a grid so that edges and corners often coincide, or anywhere. Throws what is wrong.
const DRAWINGS: &str = r"
import { draw, drawCircle, drawPolysides, drawRectangle, drawRoundedRectangle, measureVolume } from 'replicad';
export const defaultParams = { seed: 1, free: false };
export default ({ seed, free }) => {
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (sizes) => free ? sizes[0] + random() * (sizes.at(-1) - sizes[0]) : sizes[Math.floor(random() * sizes.length)];
  const shapes = [
    () => drawCircle(pick([0.3, 2, 3])),
    () => drawRoundedRectangle(pick([3, 4, 6]), pick([3, 4, 6]), 1),
    () => drawPolysides(pick([0.3, 2, 3]), 6),
    () => drawRectangle(pick([1, 2, 4, 6]), pick([1, 2, 4, 6])),
  ];
  const place = () => pick([0, 1, 2, 3]);
  const next = () => shapes[Math.floor(random() * 4)]().translate(place(), place());
  const solid = (drawing) => drawing.sketchOnPlane('XY').extrude(1);
  const size = (drawing) => (drawing.innerShape ? measureVolume(solid(drawing)) : 0);
  const wrong = [];
  for (let pair = 0; pair < 40; pair++) {
    let first = next();
    for (let step = 0; step < 3; step++) {
      const second = next();
      const before = [size(first), size(second)];
      for (const how of ['fuse', 'intersect', 'cut']) {
        const [found, right] = [size(first[how](second)), measureVolume(solid(first)[how](solid(second)))];
        if (Math.abs(found - right) > 1e-3) wrong.push(`pair ${pair}, step ${step}, ${how}: ${found} and not ${right}`);
      }
      if (size(first) !== before[0] || size(second) !== before[1]) wrong.push(`pair ${pair}, step ${step}: spoiled`);
      const cut = first.cut(second);
      first = random() < 0.4 && size(cut) > 0 ? cut : first.fuse(second);
    }
  }
  if (wrong.length) throw new Error(wrong.join('; '));
  return solid(drawRectangle(1, 1));
};";

/// Models that make more of something that they made before, each with the volume that it has to have for a `count`. One engine
/// builds each with few, with more and with few again, so what it remembers of one has to stay as it is while the next is made.
const GROWING: [(&str, &str, fn(f64) -> f64); 3] = [
    (
        "a compound inside a compound",
        "import { makeBox, makeCompound } from 'replicad';
export default ({ count }) => {
  const box = (at) => makeBox([2 * at, 0, 0], [2 * at + 1, 1, 1]);
  return makeCompound([makeCompound(Array.from({ length: count }, (_, at) => box(at))), box(-1)]);
};",
        |count| count + 1.0,
    ),
    (
        "a compound that is moved",
        "import { makeBox, makeCompound } from 'replicad';
export default ({ count }) =>
  makeCompound(Array.from({ length: count }, (_, at) => makeBox([2 * at, 0, 0], [2 * at + 1, 1, 1]))).translate(0, 0, 9);",
        |count| count,
    ),
    (
        "a face with and without its holes",
        "import { basicFaceExtrusion, drawRectangle, makeFace, Vector } from 'replicad';
export default ({ count }) => {
  const wire = (size, x) => drawRectangle(size, size).translate(x, 0).sketchOnPlane('XY').wire;
  const holes = Array.from({ length: count }, (_, at) => wire(1, 2 * at - 8).flipOrientation());
  const faces = [makeFace(wire(20, 0)), makeFace(wire(20, 0), holes.slice(1)), makeFace(wire(20, 0), holes)];
  return faces.map((face, at) => basicFaceExtrusion(face, new Vector([0, 0, 1 + at])));
};",
        |count| 400.0 + 2.0 * (400.0 - (count - 1.0)) + 3.0 * (400.0 - count),
    ),
];

/// A script, and what it has to fail with. Nothing where it has to work.
const SCRIPTS: [(&str, &str, &str); 13] = [
    (
        "a round shape that is used twice stays as it is",
        "import { drawCircle, drawRectangle, measureVolume } from 'replicad';
export default () => {
  const solid = (drawing) => drawing.sketchOnPlane('XY').extrude(1);
  const round = () => solid(drawCircle(1).translate(3, 0));
  for (const y of [0, 1]) round().fuse(solid(drawRectangle(1, 1).translate(2, y))).simplify();
  const size = measureVolume(round());
  if (Math.abs(size - Math.PI) > 1e-6) throw new Error(`${size}`);
  return round();
};",
        "",
    ),
    (
        "corners may take all of an edge",
        "import { draw, measureVolume } from 'replicad';
export default () => {
  const wall = (mode) => draw([0, 0]).lineTo([6, 0]).lineTo([6, 3]).customCorner(3, mode).lineTo([0, 3]).customCorner(3, mode).close();
  const [round, bevelled] = ['fillet', 'chamfer'].map((mode) => wall(mode).sketchOnPlane('XY').extrude(1));
  if (Math.abs(measureVolume(round) - 4.5 * Math.PI) > 1e-6) throw new Error('round');
  if (Math.abs(measureVolume(bevelled) - 9) > 1e-6) throw new Error('bevelled');
  return round;
};",
        "",
    ),
    (
        "strokes join into an eight",
        "import { draw, measureVolume } from 'replicad';
export default () => {
  const stroke = ([x0, y0, x1, y1]) => {
    const long = Math.hypot(x1 - x0, y1 - y0);
    const [u, v] = [((x1 - x0) / long) * 2.1, ((y1 - y0) / long) * 2.1];
    return draw([x0 - u + v, y0 - v - u]).lineTo([x1 + u + v, y1 + v - u]).lineTo([x1 + u - v, y1 + v + u]).lineTo([x0 - u - v, y0 - v + u]).close();
  };
  const strokes = [[0, 0, 0, 22], [14, 0, 14, 22], [0, 0, 14, 0], [0, 11, 14, 11], [0, 22, 14, 22]].map(stroke);
  const eight = strokes.slice(1).reduce((all, one) => all.fuse(one), strokes[0]).sketchOnPlane('XY').extrude(1);
  if (Math.abs(measureVolume(eight) - (18.2 * 26.2 - 2 * 9.8 * 6.8)) > 1e-6) throw new Error(`${measureVolume(eight)}`);
  return eight;
};",
        "",
    ),
    (
        "200 holes cut one by one, and one more over two of them",
        "import { drawCircle, drawRectangle, measureVolume } from 'replicad';
export default () => {
  const start = Date.now();
  let plate = drawRectangle(210, 110);
  for (let i = 0; i < 200; i++) plate = plate.cut(drawCircle(3).translate((i % 20) * 10 - 95, Math.floor(i / 20) * 10 - 45));
  const solid = (drawing) => drawing.sketchOnPlane('XY').extrude(1);
  const whole = measureVolume(solid(plate));
  if (Math.abs(whole - (210 * 110 - 200 * 9 * Math.PI)) > 1e-3) throw new Error(`${whole}`);
  const across = plate.cut(drawRectangle(10, 2).translate(0, 5));
  const right = measureVolume(solid(plate).cut(solid(drawRectangle(10, 2).translate(0, 5))));
  if (Math.abs(measureVolume(solid(across)) - right) > 1e-3) throw new Error('across');
  if (Date.now() - start > 15000) throw new Error('slow');
  return solid(across);
};",
        "",
    ),
    (
        "a type that is imported like a value does no harm",
        "import { makeCylinder, NoSuchType } from 'replicad';
export default (): NoSuchType => makeCylinder(1, 1);",
        "",
    ),
    (
        "a module can be asked whether it has something",
        "import * as replicad from 'replicad';
export default () => (replicad.fuseAll ? undefined : replicad.makeCylinder(1, 1));",
        "",
    ),
    (
        "a method is not a function to import",
        "import { fuseAll, makeCylinder } from 'replicad';
export default () => fuseAll([makeCylinder(1, 1)]);",
        "Replicad does not export “fuseAll”. It is a method of a solid: solid.fuseAll(…)",
    ),
    (
        "a file without that name",
        "import { nothing } from './other';
export default () => nothing();",
        "“other.ts” does not export “nothing”",
    ),
    (
        "a hole that breaks the part around it says so",
        "import { draw, makeCylinder } from 'replicad';
export default () =>
  draw([-160, 0]).lineTo([160, 0]).lineTo([160, 500]).cubicBezierCurveTo([45, 1120], [160, 740], [52, 930])
    .lineTo([-45, 1120]).cubicBezierCurveTo([-160, 500], [-52, 930], [-160, 740]).close()
    .sketchOnPlane('XY').extrude(300)
    .cut(makeCylinder(7, 3.6, [157, 505, 100], [1, 0, 0]));",
        "faces that no tool reaches were lost",
    ),
    ("a file without a default", "import other from './other';\nexport default () => other();", "“other.ts” has no default export"),
    (
        "a corner before the first line",
        "import { draw } from 'replicad';
export default () => draw([0, 0]).customCorner(1).lineTo([1, 1]).close();",
        "customCorner() comes after a line",
    ),
    (
        "a mistake inside the library",
        "import { makeCompound } from 'replicad';
export default () => makeCompound([undefined]);",
        "Replicad failed in this call without saying why",
    ),
    ("a mistake of the script's own", "export default (values) => values.size.width;", "evaluating 'values.size.width'"),
];

fn main() -> ExitCode {
    let mut good = true;
    let mut say = |name: &str, wrong: Option<String>| {
        good &= wrong.is_none();
        println!("{name}: {}", wrong.map_or_else(|| "as it should be".to_owned(), |wrong| format!("WRONG, {wrong}")));
    };
    for (name, script, fails) in SCRIPTS {
        let reason = run(script, "{}");
        let wrong = match (&reason, fails) {
            (None, "") => None,
            (Some(reason), fails) if !fails.is_empty() && reason.contains(fails) => None,
            _ => Some(reason.unwrap_or_else(|| "it worked".to_owned())),
        };
        say(name, wrong);
    }
    for (seed, free) in [(17, false), (8, false), (3, true), (5, true)] {
        let values = format!("{{\"seed\":{seed},\"free\":{free}}}");
        say(&format!("360 drawings from {seed}{}", if free { ", placed freely" } else { "" }), run(DRAWINGS, &values));
    }
    for (name, script, volume) in GROWING {
        let engine = Engine::default();
        let wrong = [2, 5, 2, 3].into_iter().find_map(|count| grown(&engine, script, count, volume(f64::from(count))).map(|wrong| format!("with {count}: {wrong}")));
        say(&format!("{name}, with more and less in it"), wrong);
    }
    if good { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}

/// Why it failed, or nothing.
fn run(script: &str, values: &str) -> Option<String> {
    let read = |path: &str| match path {
        "main.ts" => Some(script.to_owned()),
        "other.ts" => Some("export const something = 1;".to_owned()),
        _ => None,
    };
    let made = Program::load("main.ts", &read).and_then(|program| Engine::default().run(&program, values, &|| false));
    match made {
        Ok(_) => None,
        Err(Error::Failed(reason) | Error::Script { fault: rev_zero_replicad::Fault { reason, .. }, .. }) => Some(reason),
        Err(error) => Some(format!("{error:?}")),
    }
}

/// What is wrong with a model of `count` that has to have this volume, or nothing. A new engine says how many copies it is made of.
fn grown(engine: &Engine, script: &str, count: i32, right: f64) -> Option<String> {
    let built = |engine: &Engine| {
        let program = Program::load("main.ts", &|path| (path == "main.ts").then(|| script.to_owned()))?;
        let model = engine.run(&program, &format!("{{\"count\":{count}}}"), &|| false)?;
        let mut volume = 0.0;
        for part in &model.parts {
            volume += engine.volume(&part.shape, 1e-6)?.0;
        }
        Ok::<_, Error>((volume, model.parts.iter().map(|part| part.pieces.len()).collect::<Vec<_>>()))
    };
    match (built(engine), built(&Engine::default())) {
        (Ok((volume, _)), _) if (volume - right).abs() > 1e-6 => Some(format!("{volume} and not {right}")),
        (Ok((_, copies)), Ok((_, fresh))) if copies != fresh => Some(format!("{copies:?} copies and not {fresh:?}")),
        (Ok(_), Ok(_)) => None,
        (Err(error), _) | (_, Err(error)) => Some(format!("{error:?}")),
    }
}
