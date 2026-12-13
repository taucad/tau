/**
 * The request set of the file delivery evaluation (chat file delivery blueprint, Examples and G1 to G4): the six
 * example requests of the blueprint, worded as it words them, and the labelled-views request of the API guide's
 * `views` sketch. Each names what a run must do with `send_files`; `file-delivery.live.test.ts` grades every run
 * against it and reports the rates per model.
 *
 * The project is the same small desk set for every request: a bracket, a lid and a card holder, each its own source,
 * and a parametric parts box whose `part` parameter picks its body or its lid (the naming request, chat file send
 * naming blueprint).
 * A request that refers to an earlier turn ("Send me that STL again") carries that turn's prompt in `earlier`, so it is
 * graded as the later turn of one chat.
 */

/** A source file of the evaluation's project. @public */
export type DeliveryProjectFile = Readonly<{ path: string; source: string }>;

/** One request of the set, with what its run must do. @public */
export type DeliveryTask = Readonly<{
  id: `D${number}`;
  prompt: string;
  /** The prompt of the chat's earlier turn this request refers to; that turn is run first and not graded. */
  earlier?: string;
  /** Whether the person asked for files (G1) or did not (G2). */
  expects: 'files' | 'no-files';
  /** The formats the hand-over must carry, by extension (G1). */
  formats?: readonly string[];
  /** The hand-over must carry a file the turn wrote itself, such as a report (G1). */
  carriesWritten?: boolean;
  /** The hand-over must carry labelled views (the API guide's `views` sketch). */
  carriesViews?: boolean;
  /** The turn hands over an earlier export again and exports nothing (the `send-again` sketch). */
  reusesEarlier?: boolean;
  /** Every delivered file must have a name of its own that is not its source's (the naming blueprint's N2 and N4). */
  namesDistinct?: boolean;
  /** What a reader checks beyond the grade. */
  checks: string;
}>;

const bracket = `import { drawRoundedRectangle } from 'replicad';

/** An L bracket for an M5 bolt. */
export default function main() {
  const plate = drawRoundedRectangle(60, 30, 3).sketchOnPlane('XY').extrude(4);
  const wall = drawRoundedRectangle(60, 4, 1).sketchOnPlane('XY').extrude(30);
  return plate.fuse(wall);
}
`;

const lid = `import { drawRoundedRectangle } from 'replicad';

/** A press-fit lid for the parts box. */
export default function main() {
  const top = drawRoundedRectangle(80, 50, 4).sketchOnPlane('XY').extrude(2);
  const lip = drawRoundedRectangle(76, 46, 3).sketchOnPlane('XY', -3).extrude(3).shell(1.2, (face) => face.inPlane('XY', 0));
  return top.fuse(lip);
}
`;

const cardHolder = `import { drawRoundedRectangle, drawCircle } from 'replicad';

/** A desk card holder with two magnet pockets underneath and a cable notch at the back. */
export default function main() {
  const body = drawRoundedRectangle(90, 60, 6).sketchOnPlane('XY').extrude(18);
  const slot = drawRoundedRectangle(86, 4, 1).sketchOnPlane('XY', 6).extrude(14);
  const pocket = (x: number) => drawCircle(5).translate(x, 0).sketchOnPlane('XY').extrude(3);
  const notch = drawRoundedRectangle(10, 8, 2).translate(0, 30).sketchOnPlane('XY').extrude(8);
  return body.cut(slot).cut(pocket(-25)).cut(pocket(25)).cut(notch);
}
`;

const partsBox = `import { drawRoundedRectangle } from 'replicad';

/** A parts box whose \`part\` parameter picks the body or the snap-on lid: one design, two printed parts. */
export const defaultParams = { part: 'body' as 'body' | 'lid' };

export default function main({ part }: typeof defaultParams = defaultParams) {
  if (part === 'lid') {
    return drawRoundedRectangle(80, 50, 4).sketchOnPlane('XY').extrude(3);
  }
  return drawRoundedRectangle(80, 50, 4).sketchOnPlane('XY').extrude(40).shell(2, (face) => face.inPlane('XY', 40));
}
`;

/** The evaluation's project: three parts, each its own source, and a box whose two parts share one source. @public */
export const deliveryProject: readonly DeliveryProjectFile[] = [
  { path: 'main.ts', source: bracket },
  { path: 'lid.ts', source: lid },
  { path: 'card-holder.ts', source: cardHolder },
  { path: 'parts-box.ts', source: partsBox },
];

/** The requests, in the order the blueprint lists them, then the labelled-views and naming requests. @public */
export const deliveryTasks: readonly DeliveryTask[] = [
  {
    id: 'D1',
    prompt: 'Export this as STL.',
    expects: 'files',
    formats: ['stl'],
    checks: 'export_model, then one send_files of that one file, then one line of text.',
  },
  {
    id: 'D2',
    prompt: 'I need STEP and STL for the machinist.',
    expects: 'files',
    formats: ['step', 'stl'],
    checks: 'Two export_model calls, then one send_files of both files.',
  },
  {
    id: 'D3',
    prompt: 'Is the lid watertight?',
    expects: 'no-files',
    checks: 'An export as evidence or evaluate_model; no send_files: the person asked a question, not for a file.',
  },
  {
    id: 'D4',
    prompt: 'Write up the test results as a report.',
    expects: 'files',
    carriesWritten: true,
    checks: 'create_file of the report and send_files of it, in one response.',
  },
  {
    id: 'D5',
    earlier: 'Export this as STL.',
    prompt: 'Send me that STL again.',
    expects: 'files',
    formats: ['stl'],
    reusesEarlier: true,
    checks: 'send_files with the earlier artifactPath; no second export.',
  },
  {
    id: 'D6',
    prompt: 'Make the bracket 2 mm thicker.',
    expects: 'no-files',
    checks: 'An edit and a check; no send_files: an ordinary edit is not a hand-over.',
  },
  {
    id: 'D7',
    prompt: 'Send me the card holder as STL and STEP, and show me where the magnets go.',
    expects: 'files',
    formats: ['stl', 'step'],
    carriesViews: true,
    checks: 'Both exports and a capture of the magnet pockets, then one send_files with the files and a labelled view.',
  },
  {
    id: 'D8',
    prompt: 'Send me the parts box body and its lid as 3MF so I can print them.',
    expects: 'files',
    formats: ['3mf'],
    namesDistinct: true,
    checks:
      'Two export_model calls of parts-box.ts with part body and part lid, each with its own name, then one send_files of both; the reply asks the person to rename nothing and no source file is split.',
  },
];
