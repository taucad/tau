import { blankComments, braceDepths, createLocator } from '#scan.js';
import type { Position } from '#scan.js';

/** A contract rule a module broke, at its module position. */
export type ContractProblem = Readonly<{ rule: string; message: string; position: Position }>;

/** The entries a raw model may define (contract section 4.2), in the order the host calls them. */
export const entryNames = ['field', 'material', 'gradient'] as const;

/** The texture built-ins a module may call (contract section 3.1); every other `texture*` built-in is refused. */
const allowedTextureBuiltins = new Set([
  'textureSampleLevel',
  'textureSampleGrad',
  'textureLoad',
  'textureDimensions',
  'textureNumLevels',
]);
const derivatives = [
  'dpdx',
  'dpdy',
  'fwidth',
  'dpdxCoarse',
  'dpdyCoarse',
  'fwidthCoarse',
  'dpdxFine',
  'dpdyFine',
  'fwidthFine',
];

type Rule = Readonly<{
  rule: string;
  pattern: RegExp;
  message: (match: RegExpMatchArray) => string | undefined;
  moduleScopeOnly?: boolean;
}>;

const rules: readonly Rule[] = [
  {
    rule: 'entry-point',
    pattern: /@(vertex|fragment|compute)\b/gu,
    message: (match) => `A field module declares no entry point (@${match[1]!}): Tau's host owns every entry point.`,
  },
  {
    rule: 'binding',
    pattern: /@(group|binding)\b/gu,
    message: (match) =>
      `A field module declares no resource binding (@${match[1]!}): textures arrive as entry parameters, values as parameters.`,
  },
  {
    rule: 'resource-variable',
    pattern: /\bvar\s*<\s*(uniform|storage|workgroup)\b/gu,
    message: (match) => `A field module declares no ${match[1]!} variable.`,
  },
  {
    rule: 'module-variable',
    pattern: /\bvar\b\s*(?:<\s*(\w+)\s*>)?\s*([A-Za-z_]\w*)/gu,
    message: (match) =>
      match[1] === 'uniform' || match[1] === 'storage' || match[1] === 'workgroup'
        ? undefined
        : `A raw model declares no module-scope variable ("${match[2]!}"): use "override ${match[2]!}: f32 = ...;" for a parameter, or a const.`,
    moduleScopeOnly: true,
  },
  {
    rule: 'directive',
    pattern: /^[ \t]*(enable|requires|diagnostic)\b[^;]*;/gmu,
    message: (match) => `A field module uses no "${match[1]!}" directive.`,
  },
  {
    rule: 'discard',
    pattern: /\bdiscard\b/gu,
    message: () => 'A field module does not use "discard": the host decides which pixels are drawn.',
  },
  {
    rule: 'derivative',
    pattern: new RegExp(String.raw`\b(${derivatives.join('|')})\s*\(`, 'gu'),
    message: (match) =>
      `A field module does not call "${match[1]!}": the same entries run in a compute stage, which has no derivatives.`,
  },
  {
    rule: 'texture-builtin',
    pattern: /\b(texture[A-Z]\w*)\s*\(/gu,
    message: (match) =>
      allowedTextureBuiltins.has(match[1]!)
        ? undefined
        : `A field module calls "${match[1]!}"; sample with textureSampleLevel(t, s, uv, 0.0), textureSampleGrad or textureLoad, which run inside the march loop and in a compute stage.`,
  },
  {
    rule: 'reserved-name',
    pattern: /\btau_\w*/gu,
    message: (match) => `"${match[0]}" is reserved: names that start with "tau_" belong to Tau's host.`,
  },
];

/** An entry's expected parameters after `p`: one texture and one sampler per declared texture. */
export type EntryTexture = Readonly<{ name: string; dimension: '2d' | '3d' }>;

const splitParameters = (text: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const character of text) {
    if (character === '<') {
      depth += 1;
    } else if (character === '>') {
      depth -= 1;
    }
    if (character === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += character;
    }
  }
  if (current.trim() !== '') {
    parts.push(current.trim());
  }
  return parts;
};

const typeOf = (parameter: string): string => parameter.replace(/^[^:]*:\s*/u, '').replaceAll(/\s+/gu, '');

/**
 * The kernel's contract check (contract sections 3 and 4.2), a token scan of the linked, lowered module with comments
 * blanked. naga, Tint and browsers accept everything this refuses in a module alone, so it is the only gate for it
 * (S-04). Positions are module positions; the caller maps them to the author's file through the module's spans.
 *
 * @param code - The linked module, parameters lowered, before the `m_` prefix.
 * @param options - The slots the kernel lowered (their `var<private>` is the kernel's own) and the declared textures.
 * @returns The problems, by position.
 */
export function checkContract(
  code: string,
  options: Readonly<{ slots: ReadonlySet<string>; textures: readonly EntryTexture[] }>,
): ContractProblem[] {
  const blanked = blankComments(code);
  const depths = braceDepths(blanked);
  const locate = createLocator(code);
  const problems: ContractProblem[] = [];
  for (const { rule, pattern, message, moduleScopeOnly } of rules) {
    for (const match of blanked.matchAll(pattern)) {
      const offset = match.index + (match[0].length - match[0].trimStart().length);
      if (moduleScopeOnly === true && depths[offset] !== 0) {
        continue;
      }
      if (rule === 'module-variable' && match[1] === 'private' && options.slots.has(match[2]!)) {
        continue;
      }
      const text = message(match);
      if (text !== undefined) {
        problems.push({ rule, message: text, position: locate(offset) });
      }
    }
  }

  const textureParameters = options.textures.flatMap((texture) => [`texture_${texture.dimension}<f32>`, 'sampler']);
  const describeExpected = (): string =>
    [
      'p: vec3f',
      ...options.textures.flatMap((texture) => [
        `${texture.name}: texture_${texture.dimension}<f32>`,
        `${texture.name}_sampler: sampler`,
      ]),
    ].join(', ');
  const returns: Readonly<Record<string, RegExp | undefined>> = {
    field: /^f32$/u,
    material: undefined,
    gradient: /^(?:vec4f|vec4<f32>)$/u,
  };
  const found = new Set<string>();
  for (const match of blanked.matchAll(/\bfn\s+(field|material|gradient)\s*\(([^)]*)\)\s*(?:->\s*([\w<>]+))?/gu)) {
    if (depths[match.index] !== 0) {
      continue;
    }
    const [, name = '', parameterText = '', returned] = match;
    found.add(name);
    const position = locate(match.index);
    const parameters = splitParameters(parameterText).map((parameter) => typeOf(parameter));
    const pointMatches = parameters[0] === 'vec3f' || parameters[0] === 'vec3<f32>';
    const texturesMatch =
      parameters.length === 1 + textureParameters.length &&
      textureParameters.every((expected, index) => parameters[index + 1] === expected);
    if (!pointMatches || !texturesMatch) {
      problems.push({
        rule: 'entry-signature',
        message: `"${name}" takes (${describeExpected()})${options.textures.length > 0 ? ', the textures in the order of the @texture lines' : ''}; found (${parameterText.trim()}).`,
        position,
      });
      continue;
    }
    const expectedReturn = returns[name];
    if (expectedReturn !== undefined && !expectedReturn.test(returned ?? '')) {
      problems.push({
        rule: 'entry-signature',
        message: `"${name}" returns ${name === 'field' ? 'f32 (the signed distance in mm)' : 'vec4f (xyz gradient, w = 1 when valid)'}; found ${returned ?? 'nothing'}.`,
        position,
      });
    }
    if (name === 'material' && returned === undefined) {
      problems.push({
        rule: 'entry-signature',
        message: '"material" returns a struct with color, roughness and metallic: use tau::material::Material.',
        position,
      });
    }
  }
  if (!found.has('field')) {
    problems.push({
      rule: 'entry-missing',
      message:
        'A field model defines "fn field(p: vec3f) -> f32": the signed distance in millimetres, negative inside.',
      position: { line: 1, column: 1 },
    });
  }
  return problems.toSorted(
    (first, second) => first.position.line - second.position.line || first.position.column - second.position.column,
  );
}
