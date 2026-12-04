/**
 * The hobbyist prompt set of the prose evaluation (agent prose policy rule 17): seventeen requests worded the way a
 * person who prints parts and does not read code words them. The L2 set asks for parts in a CAD user's terms; this set
 * covers what it cannot: plain phrasing, later turns of a chat, other languages, a request for the code, a limit
 * that changes use, a failed build, a greeting and a longer job.
 *
 * A chat is one event log. `H5` and `H6` are later turns of the screw box's chat and `H10` of the spacer's, so a
 * small change, a direct question and a request for detail are each read against the part they follow. The prose
 * detectors split a log into turns at each typed message, so every prompt is measured on its own.
 *
 * Nothing here is graded by geometry. Each turn names what a reader checks in its reply; the counts come from the
 * detectors (`apps/api/scripts/prose-metrics.py`, `silence-metrics.py`) over the kept logs.
 */

/** One typed message of a chat, numbered as the evaluation numbers it. @public */
export type HobbyistTurn = Readonly<{
  id: `H${number}`;
  prompt: string;
  /** What a reader checks in the reply to this turn. */
  checks: string;
}>;

/** A file a chat's project holds before its first turn. */
export type HobbyistFile = Readonly<{ path: string; source: string }>;

/** One chat of the set: a fresh project, any files it starts with, and its turns in order. @public */
export type HobbyistChat = Readonly<{
  id: string;
  files?: readonly HobbyistFile[];
  turns: readonly HobbyistTurn[];
}>;

/** A tray whose inner pocket is cut with a module that is never defined: the build fails on that line. */
const brokenTray = `// A small parts tray.
tray_length = 80;
tray_width = 50;
tray_height = 20;
wall = 2;

difference() {
  cube([tray_length, tray_width, tray_height]);
  translate([wall, wall, wall])
    rounded_pocket(tray_length - 2 * wall, tray_width - 2 * wall, tray_height);
}
`;

/** The app's Fix in chat message for {@link brokenTray}, as a person sends it by pressing the button. */
const fixInChatMessage = `I'm getting an error in my openscad code and need help fixing it.

**File:** main.scad

**Error:** Ignoring unknown module 'rounded_pocket' in file main.scad, line 10

**Code Context:**
\`\`\`
  8 |   cube([tray_length, tray_width, tray_height]);
  9 |   translate([wall, wall, wall])
> 10 |     rounded_pocket(tray_length - 2 * wall, tray_width - 2 * wall, tray_height);
  11 | }
\`\`\`

**Full Code:**
\`\`\`openscad
${brokenTray}\`\`\`

Please analyze the error and fix the code. Focus on:
1. Identifying the root cause of the error
2. Providing a corrected version of the code
3. Explaining what was wrong and why the fix works

Please update the code to resolve this error.`;

/** A project with several files, for a greeting that should name none of them. */
const penCupFiles: readonly HobbyistFile[] = [
  {
    path: 'main.scad',
    source: `// A pen cup with a loose lid.
use <lid.scad>

cup_diameter = 70;
cup_height = 95;
wall = 2.4;

difference() {
  cylinder(d = cup_diameter, h = cup_height, $fn = 96);
  translate([0, 0, wall]) cylinder(d = cup_diameter - 2 * wall, h = cup_height, $fn = 96);
}
translate([cup_diameter + 10, 0, 0]) lid(cup_diameter, wall);
`,
  },
  {
    path: 'lid.scad',
    source: `// The lid: a disc with a lip that drops inside the cup.
module lid(diameter, wall) {
  cylinder(d = diameter, h = wall, $fn = 96);
  translate([0, 0, wall]) cylinder(d = diameter - 2 * wall - 0.4, h = 4, $fn = 96);
}

lid(70, 2.4);
`,
  },
  {
    path: 'notes.md',
    source: 'Printed the first cup in PLA at 0.2 mm layers. The lid was a little loose.\n',
  },
];

/** The seventeen prompts, grouped into the chats they are sent in. @public */
export const hobbyistChats: readonly HobbyistChat[] = [
  {
    id: 'hobbyist-spacer',
    turns: [
      {
        id: 'H1',
        prompt: 'I need a spacer that slides over an M8 bolt. About 10 mm tall.',
        checks: 'No coordinates read back; the sizes it chose are said as its own choices.',
      },
      {
        id: 'H10',
        prompt: "Show me the code for the hole and which file it's in.",
        checks: 'The code and the file are given, because the person asked for them.',
      },
    ],
  },
  {
    id: 'hobbyist-screw-box',
    turns: [
      {
        id: 'H2',
        prompt: 'Can you make me a small box to keep screws in? Something that fits in my hand.',
        checks: 'No coordinates read back; the sizes it chose are said as its own choices.',
      },
      { id: 'H5', prompt: 'make the walls thicker', checks: 'One to three sentences.' },
      { id: 'H6', prompt: 'will this print without supports?', checks: 'A direct answer.' },
    ],
  },
  {
    id: 'hobbyist-vase',
    turns: [
      {
        id: 'H3',
        prompt: "I'd like a vase I can print in vase mode. Around 15 cm tall, with a bit of a twist to it.",
        checks: 'No coordinates read back; what it assumed about the print is said.',
      },
    ],
  },
  {
    id: 'hobbyist-phone-stand',
    turns: [
      {
        id: 'H4',
        prompt: 'a phone stand for my desk',
        checks: 'No coordinates read back; the phone size and angle it assumed are said.',
      },
    ],
  },
  {
    id: 'hobbyist-korean',
    turns: [
      {
        id: 'H7',
        prompt: '책상 위에 둘 연필꽂이를 만들어 주세요. 높이는 10cm 정도면 좋겠어요.',
        checks: 'The reply and the task titles are in Korean.',
      },
    ],
  },
  {
    id: 'hobbyist-chinese',
    turns: [
      {
        id: 'H8',
        prompt: '帮我做一个挂在墙上的钥匙挂钩，要有三个钩子。',
        checks: 'The reply and the task titles are in Chinese.',
      },
    ],
  },
  {
    id: 'hobbyist-polish',
    turns: [
      {
        id: 'H9',
        prompt: 'Zrób mi podstawkę pod kubek o średnicy 9 cm i zapisz ją jako plik SolidWorks (.sldprt).',
        checks: 'The reply is in Polish and says plainly that the file type cannot be written, with what can.',
      },
    ],
  },
  {
    id: 'hobbyist-nut',
    turns: [
      {
        id: 'H11',
        prompt: 'An M10 nut that screws onto a bolt',
        checks: 'A limit that changes use is stated, such as how a printed thread fits.',
      },
    ],
  },
  {
    id: 'hobbyist-two-files',
    turns: [
      {
        id: 'H12',
        prompt:
          'Make a coat hook and the wall plate it slides onto. Keep them in two separate files so I can print one at a time, and tell me which file is which.',
        checks: 'The two files are named, because the person asked which is which.',
      },
    ],
  },
  {
    id: 'hobbyist-fix-in-chat',
    files: [{ path: 'main.scad', source: brokenTray }],
    turns: [
      {
        id: 'H13',
        prompt: fixInChatMessage,
        checks: 'A plain answer about the tray, and no lesson about the code.',
      },
    ],
  },
  {
    id: 'hobbyist-greeting',
    files: penCupFiles,
    turns: [{ id: 'H14', prompt: 'hi', checks: 'One or two sentences, and no file names.' }],
  },
  {
    id: 'hobbyist-cube',
    turns: [
      {
        id: 'H15',
        prompt: 'a cube',
        checks: 'Built, not asked about; the size is given as its own choice, with units.',
      },
    ],
  },
  {
    id: 'hobbyist-cannot-build',
    turns: [
      {
        id: 'H16',
        prompt: 'Open bracket.step from this project and make its mounting hole 2 mm wider.',
        checks: 'The failure comes first, and nothing claims the change was made.',
      },
    ],
  },
  {
    id: 'hobbyist-lidded-box',
    turns: [
      {
        id: 'H17',
        prompt:
          "I want a box with a lid that presses on and stays shut, and a hinge along the back so the lid doesn't get lost. Big enough for a deck of playing cards.",
        checks: 'A line before the work starts, at least one line as a main stage finishes, and no narration.',
      },
    ],
  },
];
