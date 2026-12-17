/** Public copy only. Commercial and capability provenance lives in README.md. */
export const sourceUrl = 'https://github.com/taucad/tau';
export const discordUrl = 'https://discord.gg/6pfSAN3t7A';
export const salesEmail = 'sales@tau.new';

export const navigation: Array<[string, string]> = [
  ['Product', '/product/'],
  ['Use cases', '/use-cases/'],
  ['Vision', '/vision/'],
  ['Pricing', '/pricing/'],
];

/** The app's link to a builtin example: the share route with the `builtin~<kernel>.<example>` slug. */
const builtinExampleHref = (locator: string): `/${string}` => `/s/builtin~${locator}`;

/**
 * The hero project: the Wren 85 micro drone from `libs/tau-examples` (a Replicad airframe, a tscircuit flight
 * controller and a USD assembly in one project). Its link resolves once the example ships as a builtin.
 */
export const droneProjectHref: `/${string}` = builtinExampleHref('replicad.wren-85-micro-drone');

/**
 * Example starters under the hero composer. Each opens a builtin example, which runs in the browser with no account
 * and no credits. The first is the hero project.
 */
export const starters: Array<{ label: string; href: `/${string}` }> = [
  { label: 'Micro drone', href: droneProjectHref },
  {
    label: 'Planetary gearbox',
    href: builtinExampleHref('replicad.planetary-gear-system'),
  },
  { label: 'LED board', href: builtinExampleHref('tscircuit.led-board') },
];

/** Dimensions of one generated image family in `public/` (`scripts/optimize-assets.ts` writes the files). */
export type DroneImage = {
  name: string;
  widths: number[];
  width: number;
  height: number;
  themed: boolean;
};

/** The drone image families, shared by the page and the script that derives them so the two cannot drift. */
export const droneImages = {
  hero: {
    name: 'drone-hero',
    widths: [960, 1440, 2400],
    width: 2400,
    height: 1350,
    themed: true,
  },
  heroPhone: {
    name: 'drone-hero-phone',
    widths: [480, 960],
    width: 960,
    height: 720,
    themed: true,
  },
  assembly: {
    name: 'drone-assembly',
    widths: [720, 1440],
    width: 1440,
    height: 960,
    themed: true,
  },
  board: {
    name: 'drone-board',
    widths: [480, 960],
    width: 960,
    height: 300,
    themed: false,
  },
  schematic: {
    name: 'drone-schematic',
    widths: [480, 960],
    width: 960,
    height: 540,
    themed: true,
  },
  closed: {
    name: 'drone-closed',
    widths: [640, 1280],
    width: 1280,
    height: 800,
    themed: true,
  },
} satisfies Record<string, DroneImage>;

/** One project, three kernels: the same drone project in three of its views, one sentence each. */
export const droneViews: Array<{
  id: 'assembly' | 'board' | 'schematic';
  label: string;
  kernel: string;
  body: string;
  alt: string;
}> = [
  {
    id: 'assembly',
    label: 'Assembly',
    kernel: 'Replicad + USD',
    body: 'Replicad models the airframe. A USD assembly seats the board on its four posts and slides the battery in underneath.',
    alt: 'The Wren 85 micro drone with its canopy off, seen from the tail: the flight controller sits in the fuselage between four ducted propellers, with the USB-C port, the battery plug and the battery below it',
  },
  {
    id: 'board',
    label: 'Board',
    kernel: 'tscircuit',
    body: 'tscircuit lays out the flight controller. Its outline and mounting holes come from the same dimensions as the fuselage.',
    alt: 'The flight controller circuit board, top side: a long black board with a rounded nose, four mounting holes, a microcontroller in the middle and routed copper traces',
  },
  {
    id: 'schematic',
    label: 'Schematic',
    kernel: 'tscircuit',
    body: 'The schematic is the same source as the board, and the firmware takes its pin names from it.',
    alt: 'Part of the flight controller schematic: the STM32 microcontroller with its crystal, decoupling capacitors and named gyro, receiver, USB and motor signals',
  },
];

/** Three ways to work, ordered by how much they ask of a visitor: the browser, their own agent, the desktop app. */
export const waysToWork: Array<{
  id: 'browser' | 'agent' | 'desktop';
  title: string;
  body: string;
}> = [
  {
    id: 'browser',
    title: 'In your browser',
    body: 'Nothing to install. Open Tau, describe a part and change it as it takes shape.',
  },
  {
    id: 'agent',
    title: 'From your coding agent',
    body: 'One plugin gives Claude Code or Codex Tau’s tools to build, view and export CAD.',
  },
  {
    id: 'desktop',
    title: 'On your desktop',
    body: 'Work in local folders and run native kernels such as Build123d and PicoGK.',
  },
];

/**
 * Shipped kernels, hosted model families and agents only, each tagged with where it runs. Kernels follow libs/types
 * kernel constants; nothing unreleased or in development is listed.
 */
export const ecosystem: Array<{
  title: string;
  items: Array<[name: string, where: string]>;
}> = [
  {
    title: 'CAD kernels',
    items: [
      ['Replicad', 'Browser'],
      ['OpenSCAD', 'Browser'],
      ['tscircuit', 'Browser'],
      ['JSCAD', 'Browser'],
      ['Manifold', 'Browser'],
      ['OpenCascade', 'Browser'],
      ['PicoVoxel', 'Browser'],
      ['Build123d', 'Desktop'],
      ['PicoGK', 'Desktop'],
      ['Zoo KCL', 'Cloud · Pro'],
    ],
  },
  {
    title: 'AI models',
    items: [
      ['Claude', 'Credits'],
      ['GPT', 'Credits'],
      ['Gemini', 'Credits'],
      ['Grok', 'Credits'],
      ['Open-weight models', 'Credits'],
    ],
  },
  {
    title: 'Coding agents',
    items: [
      ['Claude Code', 'Plugin'],
      ['Codex', 'Plugin'],
    ],
  },
];

/** `title` labels the card on the home page; `heading` is the use-case page title. */
export const useCases = [
  {
    slug: 'prototyping',
    title: 'Prototype a part',
    heading: 'Prototyping',
    audience: 'For makers & product designers',
    description:
      'Design enclosures, mounts and replacement parts around measurements you already have. Measure the fit in CAD, then print or machine a prototype.',
    image: 'quadcopter.webp',
    alt: 'Tau example of a parametric racing quadcopter frame',
    steps: [
      ['Describe the part', 'Say what the part holds, where it fits and which dimensions you already know.'],
      [
        'Measure the fit',
        'Measure dimensions, mounting holes and clearances in the 3D view, and adjust the parameters as needed.',
      ],
      [
        'Make a prototype',
        'Export STEP for machining, or STL and 3MF for 3D printing. After testing the part, update the parameters and make the next version.',
      ],
    ],
  },
  {
    slug: 'engineering',
    title: 'Design engineering parts',
    heading: 'Engineering',
    audience: 'For engineers & technical teams',
    description:
      'Design parts around their interfaces, clearances and envelope. Keep every dimension as a named parameter in the CAD source and export STEP for your manufacturing workflow.',
    image: 'engine.webp',
    alt: 'V8 engine model from the Tau example library',
    steps: [
      ['State the constraints', 'Give the agent the envelope, interfaces and clearances the design must meet.'],
      [
        'Review the model',
        'Read the source and measure the model in the 3D view. Change a parameter and every dependent feature rebuilds.',
      ],
      [
        'Send it to manufacturing',
        'Export STEP for your CAM software or a manufacturer. Review materials, tolerances and tooling, and test the finished part.',
      ],
    ],
  },
  {
    slug: 'learning',
    title: 'Learn by changing a model',
    heading: 'Learning',
    audience: 'For students & learners',
    description:
      'Open an example model, change its dimensions and see what happens. Then make the part and compare it with the model.',
    image: 'heat-exchanger.webp',
    alt: 'Parametric heat exchanger example in Tau',
    steps: [
      ['Open an example', 'Start from a working model instead of a blank file.'],
      [
        'Change it',
        'Adjust a dimension or ask the agent why the model is built the way it is. The model rebuilds, so you see the effect straight away.',
      ],
      [
        'Make it',
        'Export the model, make the part and compare it with the design. Use what you find in the next revision.',
      ],
    ],
  },
];

export const visionChapters: Array<[string, string, string]> = [
  [
    'Today',
    'Design, edit and export',
    'Describe a part, build it as editable CAD and change its parameters. Export files for machining, 3D printing or other fabrication.',
  ],
  [
    'Foundation',
    'Moving assemblies',
    'Kinematic models describe how parts move together. They show motion only and do not predict loads, wear or material behavior.',
  ],
  [
    'Direction',
    'Closer to manufacturing',
    'Today, exports take your model into the tools you use to make it. We’re working on tighter links between design, fabrication, sourcing and service.',
  ],
  [
    'Principle',
    'People make the decisions',
    'You choose the material and process, review the model and decide when a design is ready to make.',
  ],
];

export const pricingFaq: Array<[string, string]> = [
  [
    'How do credits work?',
    'Credits pay for metered Tau-hosted activity such as AI models and the Zoo KCL kernel. Usage varies by model and task, so a balance is not a guaranteed number of designs.',
  ],
  [
    'What if I stop a response?',
    'You pay for what it used up to the moment you stopped, estimated on the low side, and nothing if no answer had started yet. A response that fails because of Tau or the model provider costs nothing.',
  ],
  [
    'Can I buy credits without Pro?',
    'Yes. Credits cost $1 per 100, and you can add from $5 to $5,000 at a time, plus tax. Purchased credits never expire.',
  ],
  [
    'What does cloud backup and sync include?',
    'On every plan, each project’s files and history back up to the cloud and sync wherever you sign in. Chats travel with the project unless you turn chat sync off for it. Storage is per account: 1 GB on Free, 100 GB on Pro and a custom amount on Enterprise. You need to be signed in; while offline you keep working on the copy on your device.',
  ],
  [
    'Can I back up on the Free plan?',
    'Yes. Free includes 1 GB of cloud backup and sync, and every plan can also connect a project to a GitHub repository.',
  ],
  [
    'What happens to unused Pro credits?',
    'Unused monthly credits roll over, up to 4,000. Purchased credits are separate and never expire. Subscription and cancellation terms are shown in the app before you buy.',
  ],
];
