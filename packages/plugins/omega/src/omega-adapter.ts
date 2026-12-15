/**
 * Wrap Omega Core's raw WGSL module as a Tau field artifact (field contract v0, `model/vnd.tau.field+json`).
 *
 * Omega emits a module whose every input is a function argument: `sdShape(p, time, <one argument per slider>)`.
 * The contract wants module-scope `var<private>` slots and entries of `p` alone. This adapter declares one slot per
 * argument, renames each lifted literal to a name that survives an edit above it, and appends the contract entries.
 *
 * The host declarations restate what Omega Core's own host wrapper declares (`backend/wgsl/host.go`, MIT, Copyright
 * (c) 2026 Gradient Control Laboratories, LLC): the two structs by layout, the private state by name and initial
 * value, and `gsl_min` by its "nearest crossing" rule.
 */
import { createHash } from 'node:crypto';

import type { OmegaBounds, OmegaCompilation } from '#omega.protocol.js';

/** The media type of a field artifact (field contract v0, section 1). @public */
export const fieldMimeType = 'model/vnd.tau.field+json';

/**
 * Proposed contract limits (blueprint D-20): a module above them is refused rather than handed to a GPU driver.
 * @public
 */
export const omegaFieldLimits = { codeBytes: 262_144, slots: 128, uniformBytes: 1024 } as const;

type SlotType = 'f32' | 'vec2f' | 'vec3f' | 'vec4f';

/** One parameter slot of the uniform block (field contract v0, `FieldUniform`). @public */
export type OmegaFieldUniform = {
  readonly name: string;
  readonly type: SlotType;
  readonly offset: number;
  readonly size: number;
  readonly pointer: string;
  readonly scale: number;
};

type Vec3 = readonly [number, number, number];

/** A field contract v0 envelope, as this kernel emits it. @public */
export type OmegaFieldProgram = {
  readonly version: 0;
  readonly requires: readonly string[];
  readonly module: {
    readonly code: string;
    readonly entries: { readonly field: string; readonly material?: string; readonly gradient?: string };
    readonly hash: string;
  };
  readonly uniforms: {
    readonly members: readonly OmegaFieldUniform[];
    readonly byteLength: number;
    readonly values: Readonly<Record<string, number | readonly number[]>>;
    readonly hash: string;
  };
  readonly frame: { readonly length: 'mm'; readonly up: '+z' };
  readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
  readonly distance: { readonly quality: 'bound' | 'unknown'; readonly stepScale: number };
  // oxlint-disable-next-line tau-lint/branded-id-signature -- contract v0's part id is a free string the envelope owns.
  readonly parts: readonly [{ readonly id: string; readonly name: string }];
  readonly sources?: ReadonlyArray<{
    readonly file: string;
    readonly at: number;
    readonly line: number;
    readonly count: number;
  }>;
};

/** Where the envelope's box came from, strongest first. Only the first three are sound enclosures. @public */
export type OmegaBoundsSource = 'declared' | 'derived' | 'proven' | 'fit' | 'scene';

/**
 * Thrown when the compiled module needs something the contract reserves or forbids. `requires` names the reserved
 * features (`textures`, `time`); `reason` is a stable discriminator for everything else.
 * @public
 */
export class OmegaAdapterRefusal extends Error {
  public readonly requires: readonly string[];
  public readonly reason: string;

  public constructor(message: string, reason: string, requires: readonly string[] = []) {
    super(message);
    this.name = 'OmegaAdapterRefusal';
    this.reason = reason;
    this.requires = requires;
  }
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const escapePattern = (text: string): string => text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);
const uses = (code: string, name: string): boolean =>
  new RegExp(String.raw`\b${escapePattern(name)}\b`, 'u').test(code);
const declares = (code: string, name: string): boolean =>
  new RegExp(String.raw`\b(?:var<private>|fn|struct|const|alias)\s+${escapePattern(name)}\b`, 'u').test(code);

/** Host declarations Omega's raw module may reference. Each is emitted only when referenced and not declared. */
const hostDeclarations: ReadonlyArray<readonly [name: string, text: string]> = [
  ['gsl_shape', 'struct gsl_shape {\n  distance: f32,\n  shapeIndex: u32,\n}'],
  [
    'gsl_material',
    'struct gsl_material {\n  surface: vec4<f32>,\n  emissive: vec4<f32>,\n  volume: vec4<f32>,\n  lay: vec4<f32>,\n  present: f32,\n}',
  ],
  // Emitter-private state. At these values every feature they drive is inert (no pixel-footprint detail, no body filter).
  ['gsl_fieldFilterIdx', 'var<private> gsl_fieldFilterIdx: u32 = 0u;'],
  ['gsl_pw', 'var<private> gsl_pw: f32 = 0.0;'],
  ['gsl_pwScale', 'var<private> gsl_pwScale: f32 = 1.0;'],
  ['gsl_isShapeVisible', 'fn gsl_isShapeVisible(shapeIndex: u32) -> bool {\n  return true;\n}'],
];

/** Multi-body combine. `nearest` is Omega's rule (smallest |d| wins, sign kept); `union` is a signed minimum. */
const gslMin = {
  nearest:
    'fn gsl_min(a: gsl_shape, b: gsl_shape) -> gsl_shape {\n  if (abs(a.distance) < abs(b.distance)) { return a; }\n  return b;\n}',
  union:
    'fn gsl_min(a: gsl_shape, b: gsl_shape) -> gsl_shape {\n  if (a.distance < b.distance) { return a; }\n  return b;\n}',
} as const;

const isTexture = (type: string): boolean => type === 'sampler' || type.startsWith('texture_');
const slotTypes: Readonly<Record<string, SlotType>> = {
  f32: 'f32',
  'vec2<f32>': 'vec2f',
  'vec3<f32>': 'vec3f',
  'vec4<f32>': 'vec4f',
};
const layout: Readonly<Record<SlotType, readonly [align: number, size: number]>> = {
  f32: [4, 4],
  vec2f: [8, 8],
  vec3f: [16, 12],
  vec4f: [16, 16],
};

/** What the contract forbids in a module, checked on text with comments removed (field contract v0, section 3). */
const forbidden: ReadonlyArray<readonly [pattern: RegExp, what: string]> = [
  [/@(?:vertex|fragment|compute)\b/u, 'an entry point'],
  [/@(?:group|binding)\b|var\s*<\s*(?:uniform|storage)/u, 'a resource binding'],
  [/\b(?:texture_\w+|sampler|sampler_comparison)\b/u, 'a texture or sampler type'],
  [/^\s*(?:enable|requires)\b/mu, 'an enable or requires directive'],
  [/\bdiscard\b/u, 'discard'],
  [/\b(?:dpdx|dpdy|fwidth)\w*\s*\(/u, 'a derivative built-in'],
  [/\btextureSample\w*\s*\(/u, 'a textureSample call'],
  [/\btau_\w*/u, 'an identifier starting with tau_'],
];

/**
 * Check a module against the contract's section 3 rules.
 * @param code - Module text.
 * @returns What it violates, in words; empty when clean.
 * @public
 */
export const lintFieldModule = (code: string): string[] => {
  const text = code.replaceAll(/\/\/[^\n]*/gu, '').replaceAll(/\/\*[\s\S]*?\*\//gu, '');
  return forbidden.filter(([pattern]) => pattern.test(text)).map(([, what]) => what);
};

/** One Tau parameter the adapter derived from a slider. @public */
export type OmegaParameter = {
  readonly name: string;
  readonly default: number;
  readonly minimum: number;
  readonly maximum: number;
  readonly step: number;
  /** Seconds, when the author asked Omega's host to animate the slider. */
  readonly animationPeriod?: number;
  /** 1-based line of the `@range` literal in the document. */
  readonly line: number;
};

/** Options of {@link adaptOmega}. @public */
export type OmegaAdapterOptions = {
  /** Slider values by authored name; a missing one takes the authored literal. */
  readonly values?: Readonly<Record<string, unknown>>;
  /** `distance.stepScale`; Omega's fields are conservative almost everywhere with rare steep spots. */
  readonly stepScale?: number;
  readonly multiBody?: 'nearest' | 'union';
  /** A box from Omega's evaluator (the full worker), used in place of the `@scene` cube. */
  readonly bounds?: OmegaBounds;
};

/** The adapter's output: the envelope plus what a kernel turns into issues and telemetry. @public */
export type OmegaAdaptation = {
  readonly envelope: OmegaFieldProgram;
  readonly parameters: readonly OmegaParameter[];
  /** Things a reader should know and cannot see in the envelope. */
  readonly notes: ReadonlyArray<{ readonly reason: string; readonly message: string }>;
  readonly boundsSource: OmegaBoundsSource;
  readonly stats: {
    readonly rawBytes: number;
    readonly moduleBytes: number;
    readonly moduleLines: number;
    readonly bodies: number;
    readonly privateState: readonly string[];
  };
};

/**
 * The Tau parameters of a document: one number per `@range` slider.
 * @param sliders - Sliders from `describe` or `compile`.
 * @returns Parameters in authored order.
 * @public
 */
export const omegaParameters = (sliders: OmegaCompilation['sliders']): OmegaParameter[] =>
  sliders.map((slider) => ({
    name: slider.variableName,
    default: slider.initialValue,
    minimum: slider.min,
    maximum: slider.max,
    step: 10 ** -slider.decimals,
    ...(slider.period === undefined || slider.period === 0 ? {} : { animationPeriod: slider.period }),
    line: slider.span.startLine,
  }));

const finiteValue = (value: unknown, parameter: OmegaParameter): number => {
  if (value === undefined) {
    return parameter.default;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new OmegaAdapterRefusal(
      `Parameter ${parameter.name} must be a finite number, received ${JSON.stringify(value)}.`,
      'parameter-invalid',
    );
  }
  // The author's range is the contract with the model: outside it Omega's boxes and proofs do not hold.
  return Math.min(parameter.maximum, Math.max(parameter.minimum, value));
};

/**
 * Wrap one Omega compilation as a field contract v0 envelope.
 * @param compiled - The worker's `compile` result.
 * @param options - Slider values, step scale, the multi-body rule and an evaluator box.
 * @returns The envelope, the parameters and the notes a kernel reports.
 * @throws {OmegaAdapterRefusal} When the module needs textures or the clock, breaks a contract rule or a limit.
 * @public
 */
export const adaptOmega = (compiled: OmegaCompilation, options: OmegaAdapterOptions = {}): OmegaAdaptation => {
  const { stepScale = 0.7, multiBody = 'nearest' } = options;
  const notes: Array<{ reason: string; message: string }> = [];
  let raw = compiled.wgsl;

  // What v0 cannot carry.
  const textures = compiled.args.filter(({ type }) => isTexture(type));
  const reserved = [...(textures.length > 0 ? ['textures'] : []), ...(compiled.usesTime ? ['time'] : [])];
  if (reserved.length > 0) {
    const what = [
      ...(textures.length > 0 ? [`textures (${textures.map(({ name, type }) => `${name}: ${type}`).join(', ')})`] : []),
      ...(compiled.usesTime ? ['the animation clock'] : []),
    ];
    throw new OmegaAdapterRefusal(
      `This model needs ${what.join(' and ')}, which field artifacts do not carry yet. Remove library noise, imported meshes, spinodoids and time-driven values to view it in Tau.`,
      'reserved-feature',
      reserved,
    );
  }
  for (const [, name] of raw.matchAll(/\b(?:fn|struct|var<private>|const|alias)\s+((?:tau|omega)_\w*)/gu)) {
    throw new OmegaAdapterRefusal(
      `The compiled module declares ${String(name)}, a name reserved for Tau.`,
      'reserved-name',
    );
  }

  // Slots: one per sdShape argument.
  const parameters = omegaParameters(compiled.sliders);
  const parameterByName = new Map(parameters.map((parameter) => [parameter.name, parameter]));
  const sliderByArgument = new Map(compiled.sliders.map((slider) => [slider.paramName, slider]));
  const members: OmegaFieldUniform[] = [];
  const values: Record<string, number> = {};
  const slotLines = new Map<string, number>();
  let offset = 0;
  for (const argument of compiled.args) {
    const type = slotTypes[argument.type];
    if (type === undefined) {
      throw new OmegaAdapterRefusal(
        `sdShape argument ${argument.name}: ${argument.type} cannot be a parameter slot.`,
        'argument-type',
      );
    }
    const slider = sliderByArgument.get(argument.name);
    if (slider === undefined) {
      // A viewport control (uiPoint, uiDirection, a colour): Tau has no parameter kind for it yet.
      throw new OmegaAdapterRefusal(
        `sdShape argument ${argument.name} comes from a viewport control, not a @range slider; Tau cannot drive it yet.`,
        'ui-control',
      );
    }
    const parameter = parameterByName.get(slider.variableName);
    if (parameter === undefined || type !== 'f32') {
      throw new OmegaAdapterRefusal(`Slider ${slider.variableName} is not a scalar.`, 'argument-type');
    }
    // Omega names a lifted literal after its source position, so a comment added above it would change the module
    // text and its hash. The authored name is stable.
    const name = `omega_p_${slider.variableName}`;
    if (uses(raw, name)) {
      throw new OmegaAdapterRefusal(`Slot name ${name} already appears in the compiled module.`, 'reserved-name');
    }
    raw = raw.replaceAll(new RegExp(String.raw`\b${escapePattern(argument.name)}\b`, 'gu'), name);
    const [align, size] = layout[type];
    offset = Math.ceil(offset / align) * align;
    members.push({ name, type, offset, size, pointer: `/${slider.variableName}`, scale: 1 });
    offset += size;
    values[name] = finiteValue(options.values?.[slider.variableName], parameter);
    slotLines.set(name, parameter.line);
    if (parameter.animationPeriod !== undefined) {
      notes.push({
        reason: 'slider-period',
        message: `Slider ${parameter.name} asks for a ${String(parameter.animationPeriod)} s animation; Tau shows it as a plain parameter.`,
      });
    }
  }
  const blockAlign = Math.max(4, ...members.map(({ type }) => layout[type][0]));
  const byteLength = Math.ceil(offset / blockAlign) * blockAlign;

  // Module text.
  const lines: string[] = [];
  const push = (text: string): void => {
    lines.push(...text.split('\n'));
  };
  const sources: Array<{ file: string; at: number; line: number; count: number }> = [];
  push('// Tau field module adapted from Omega Core (GSL). Generated; do not edit.');
  push("// Host declarations Omega's raw module expects (after omega-core backend/wgsl/host.go, MIT).");
  const hasColor = declares(raw, 'gsl_colorField');
  const hasMaterial = declares(raw, 'gsl_materialField');
  const hasGradient = declares(raw, 'gsl_gradField');
  for (const [name, text] of hostDeclarations) {
    const wanted = uses(raw, name) || (name === 'gsl_material' && hasColor);
    if (wanted && !declares(raw, name)) {
      push(text);
    }
  }
  if (uses(raw, 'gsl_min') && !declares(raw, 'gsl_min')) {
    push(gslMin[multiBody]);
  }
  push('// Parameter slots: one per @range slider. The host assigns them before it calls an entry.');
  for (const member of members) {
    lines.push(`var<private> ${member.name}: ${member.type};`);
    const line = slotLines.get(member.name);
    if (line !== undefined) {
      sources.push({ file: compiled.source, at: lines.length, line, count: 1 });
    }
  }
  push('// ---- Omega Core output (gsl compile -t wgsl), slider arguments renamed to their slots ----');
  push(raw.replace(/\n+$/u, ''));
  push('// ---- Tau adapter: contract entries that forward the slots as arguments ----');

  const slotArguments = members.map(({ name }) => name);
  const call = (function_: string, ...leading: string[]): string =>
    `${function_}(${[...leading, ...slotArguments].join(', ')})`;
  const bodies = compiled.shapeCount;
  // One body: its index is 1, so the material and gradient entries need no extra field evaluation.
  const bodyAt = bodies > 1 ? `${call('sdShape', 'p', '0.0')}.shapeIndex` : '1u';

  const entries: { field: string; material?: string; gradient?: string } = { field: 'omega_field' };
  push(`fn omega_field(p: vec3f) -> f32 {\n  return ${call('sdShape', 'p', '0.0')}.distance;\n}`);
  if (hasColor || hasMaterial) {
    entries.material = 'omega_material';
    push(
      [
        'struct omega_Material {',
        '  color: vec3f,',
        '  roughness: f32,',
        '  metallic: f32,',
        '  ior: f32,',
        '  emissive: vec4f,',
        '  volume: vec4f,',
        '  lay: vec4f,',
        '}',
        'fn omega_linear(c: vec3f) -> vec3f {',
        '  return select(pow((c + vec3f(0.055)) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));',
        '}',
        'fn omega_material(p: vec3f) -> omega_Material {',
        `  let body = ${bodyAt};`,
        hasColor ? `  let c = ${call('gsl_colorField', 'p', '0.0', 'body')};` : '  let c = vec4f(0.0);',
        hasMaterial
          ? `  let m = ${call('gsl_materialField', 'p', '0.0', 'body')};`
          : '  let m = gsl_material(vec4f(0.5, 0.0, 1.5, 0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0), 0.0);',
        '  let base = select(vec3f(0.8), omega_linear(clamp(c.rgb, vec3f(0.0), vec3f(1.0))), c.a > 0.5);',
        '  return omega_Material(base, m.surface.x, m.surface.y, m.surface.z, m.emissive, m.volume, m.lay);',
        '}',
      ].join('\n'),
    );
  }
  if (hasGradient) {
    entries.gradient = 'omega_gradient';
    push(
      `fn omega_gradient(p: vec3f) -> vec4f {\n  let body = ${bodyAt};\n  return ${call('gsl_gradField', 'p', '0.0', 'body')};\n}`,
    );
  }
  const code = `${lines.join('\n')}\n`;

  const violations = lintFieldModule(code);
  if (violations.length > 0) {
    throw new OmegaAdapterRefusal(
      `The compiled module uses ${violations.join(', ')}, which a field artifact may not.`,
      'contract-violation',
    );
  }
  const moduleBytes = Buffer.byteLength(code);
  if (moduleBytes > omegaFieldLimits.codeBytes) {
    throw new OmegaAdapterRefusal(
      `The compiled module is ${String(moduleBytes)} bytes; field artifacts stop at ${String(omegaFieldLimits.codeBytes)}.${hasGradient ? ' Analytic gradients multiply module size; view the model without them.' : ''}`,
      'module-too-large',
    );
  }
  if (members.length > omegaFieldLimits.slots || byteLength > omegaFieldLimits.uniformBytes) {
    throw new OmegaAdapterRefusal(
      `The model has ${String(members.length)} sliders (${String(byteLength)} bytes of uniforms); field artifacts stop at ${String(omegaFieldLimits.slots)} slots and ${String(omegaFieldLimits.uniformBytes)} bytes.`,
      'too-many-slots',
    );
  }

  // Bounds: Omega's evaluator when the full worker answered, else the cube Omega's own host marches (@scene) widened
  // by every constant part box the compiler reports.
  let min: [number, number, number] = [Infinity, Infinity, Infinity];
  let max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const widen = (lo: Vec3, hi: Vec3): void => {
    min = [Math.min(min[0], lo[0]), Math.min(min[1], lo[1]), Math.min(min[2], lo[2])];
    max = [Math.max(max[0], hi[0]), Math.max(max[1], hi[1]), Math.max(max[2], hi[2])];
  };
  let boundsSource: OmegaBoundsSource = 'scene';
  if (options.bounds === undefined) {
    if (compiled.scene !== undefined && compiled.scene.size > 0) {
      const half = compiled.scene.size / 2;
      widen([-half, -half, -half], [half, half, half]);
    }
    for (const part of compiled.parts) {
      widen(part.lo, part.hi);
    }
    if (!Number.isFinite(min[0])) {
      throw new OmegaAdapterRefusal(
        'The document declares no @scene(size) and no part box, so Tau cannot frame it. Add `@scene(<size in mm>)` or declare `<name>.box = [lo, hi]`.',
        'bounds-missing',
      );
    }
    notes.push({
      reason: 'bounds-framing',
      message:
        'Bounds are the @scene cube and declared part boxes: a framing box, not a proven enclosure. A surface outside it is clipped.',
    });
  } else {
    boundsSource = options.bounds.source;
    // A fit can miss what is thinner than a cell: stand off by one cell on every side.
    const none: Vec3 = [0, 0, 0];
    const pad: Vec3 = options.bounds.source === 'fit' ? (options.bounds.cellSize ?? none) : none;
    widen(
      [options.bounds.min[0] - pad[0], options.bounds.min[1] - pad[1], options.bounds.min[2] - pad[2]],
      [options.bounds.max[0] + pad[0], options.bounds.max[1] + pad[1], options.bounds.max[2] + pad[2]],
    );
    if (options.bounds.source === 'fit') {
      notes.push({
        reason: 'bounds-fit',
        message: `Bounds are a sampled fit${options.bounds.reason ? ` (no proof: ${options.bounds.reason})` : ''}, grown by one cell: features thinner than a cell can fall outside.`,
      });
    }
  }

  if (bodies > 1) {
    notes.push({
      reason: 'bodies-folded',
      message: `${String(bodies)} bodies (${compiled.shapeNames.join(', ')}) are shown as one part; the combined field is exact for viewing from outside and not a solid for sectioning.`,
    });
  }
  if (hasMaterial) {
    notes.push({
      reason: 'material-narrowed',
      message:
        'Omega materials carry index of refraction, emission, volume and lay; Tau shades with colour, roughness and metallic.',
    });
  }
  notes.push({
    reason: 'distance-unknown',
    message:
      'Omega does not state a Lipschitz bound for its fields, so the artifact declares distance quality "unknown".',
  });

  const [firstName] = compiled.shapeNames;
  const canonical = (value: unknown): string => JSON.stringify(value);
  const envelope: OmegaFieldProgram = {
    version: 0,
    requires: [],
    module: {
      code,
      entries,
      hash: `sha256:${sha256(['tau.field/0', code, canonical(entries), canonical(members)].join('\0'))}`,
    },
    uniforms: { members, byteLength, values, hash: `sha256:${sha256(canonical(values))}` },
    frame: { length: 'mm', up: '+z' },
    bounds: { min, max },
    distance: { quality: 'unknown', stepScale },
    parts: [
      { id: 'model', name: bodies === 1 && firstName !== undefined && firstName !== '' ? firstName : compiled.source },
    ],
    ...(sources.length > 0 ? { sources } : {}),
  };
  return {
    envelope,
    parameters,
    notes,
    boundsSource,
    stats: {
      rawBytes: Buffer.byteLength(compiled.wgsl),
      moduleBytes,
      moduleLines: lines.length,
      bodies,
      privateState: [...new Set([...code.matchAll(/var<private>\s+(gsl_\w+)/gu)].map(([, name]) => String(name)))],
    },
  };
};
