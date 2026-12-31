import { admitJsonSchema } from '#schema-admission.js';
import { jsonSchemaBudget } from '#json-schema-budget.js';
import { admitParameterDeclaration } from '#manifest.js';
import type { ParameterDeclaration } from '#manifest.js';
import { fieldWords } from '#authoring.js';
import type { ParameterAuthoring, ParameterFieldAuthoring } from '#authoring.js';
import type { JSONSchema7 } from '@taucad/json-schema';

/** Input for projecting one admitted Draft-07 or 2020-12 schema into a native parameter declaration. @public */
export type JsonSchemaParameterDeclarationInput = Readonly<{
  schema: JSONSchema7 | Readonly<Record<string, unknown>>;
  defaults: Readonly<Record<string, unknown>>;
  schemaId: string;
  schemaName: string;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const escapePointer = (value: string): string => value.replaceAll('~', '~0').replaceAll('/', '~1');

// The carrier keeps one definitions keyword whichever dialect the author wrote.
const carrierReference = (reference: string): string => reference.replace(/^#\/\$defs\//u, '#/definitions/');
const schemaMapKeywords = new Set(['$defs', 'definitions', 'properties']);
// In 2020-12 documents admission guarantees each numeric format sits on its own JSON type, and the carrier spells
// the width as the type. Draft-07 keeps format an inert annotation.
const draft202012 = 'https://json-schema.org/draft/2020-12/schema';
const carrierWidths = new Set(['float', 'double', 'int32', 'uint32']);
const schemaArrayKeywords = new Set(['allOf', 'anyOf', 'oneOf']);
const schemaKeywords = new Set([
  'additionalItems',
  'additionalProperties',
  'contains',
  'else',
  'if',
  'items',
  'not',
  'propertyNames',
  'then',
]);
const semanticKeywords = new Set([
  'x-ogc-definition',
  'x-ogc-unit',
  'x-tau-quantity-kind',
  'x-tau-reference',
  'x-tau-space',
  'x-tau-symbol',
  'x-tau-symbols',
  'x-tau-unit',
]);

const draftTypeToNative = (value: unknown, width: string | undefined): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => draftTypeToNative(item, width));
  }
  if (value === 'number' || value === 'integer') {
    return width ?? (value === 'number' ? 'double' : 'integer');
  }
  return value;
};

// `pattern` is a keyword only on a schema object; in a name map or a data value it is an ordinary key.
type PatternRole = 'schema' | 'schemas' | 'data';
const patternChildRole = (role: PatternRole, key: string, value: unknown): PatternRole => {
  if (role !== 'schema') {
    return role === 'schemas' ? 'schema' : 'data';
  }
  if (
    schemaMapKeywords.has(key) ||
    schemaArrayKeywords.has(key) ||
    key === 'dependencies' ||
    (key === 'items' && Array.isArray(value))
  ) {
    return 'schemas';
  }
  return schemaKeywords.has(key) ? 'schema' : 'data';
};

const withoutStringPatterns = (root: Record<string, unknown>): Record<string, unknown> => {
  const projected: Record<string, unknown> = {};
  const stack: Array<{
    source: Record<string, unknown> | unknown[];
    target: Record<string, unknown> | unknown[];
    depth: number;
    role: PatternRole;
  }> = [{ source: root, target: projected, depth: 0, role: 'schema' }];
  let nodes = 0;
  while (stack.length > 0) {
    const { source, target, depth, role } = stack.pop()!;
    nodes += 1;
    if (nodes > jsonSchemaBudget.maximumNodes || depth > jsonSchemaBudget.maximumDepth) {
      throw new TypeError('SCHEMA_LIMIT: depth or node budget exceeded');
    }
    for (const [key, value] of Object.entries(source)) {
      if (role === 'schema' && key === 'pattern') {
        continue;
      }
      if (value !== null && typeof value === 'object') {
        const child: Record<string, unknown> | unknown[] = Array.isArray(value) ? [] : {};
        Reflect.set(target, key, child);
        stack.push({
          source: Array.isArray(value) ? value : (value as Record<string, unknown>),
          target: child,
          depth: depth + 1,
          role: patternChildRole(role, key, value),
        });
      } else {
        Reflect.set(target, key, value);
      }
    }
  }
  return projected;
};

// Admission has refused disagreeing unit and quantity-kind spellings, so either spelling is the claim.
const declaredUnit = (schema: Record<string, unknown>): unknown => schema['x-tau-unit'] ?? schema['x-ogc-unit'];
const declaredKind = (schema: Record<string, unknown>): unknown =>
  schema['x-ogc-definition'] ?? schema['x-tau-quantity-kind'];

type BindingMode = 'definition' | 'exact' | 'unsupported';
type VisitInput = Readonly<{
  value: unknown;
  mode: BindingMode;
  instancePointer: string;
  emit: boolean;
}>;

const createProjection = (
  root: Readonly<Record<string, unknown>>,
): Readonly<{
  schema: Record<string, unknown>;
  bindings: Readonly<Record<string, NonNullable<ParameterDeclaration['bindings']>[string]>>;
  fields: Readonly<Record<string, ParameterFieldAuthoring>>;
}> => {
  const fields: Record<string, ParameterFieldAuthoring> = {};
  let bindings: Record<string, NonNullable<ParameterDeclaration['bindings']>[string]> = {};
  const semanticDefinitions = new Set<Record<string, unknown>>();
  const referencedDefinitions = new Set<Record<string, unknown>>();
  let traversedReferences = new Set<string>();
  const nullableQuantities: Record<string, Record<string, unknown>> = {};
  const formatWidths = root['$schema'] === draft202012;

  /* JSON Structure takes no unit on a union, so `number | null` with a unit becomes the qualified
   * form the compiler admits: a referenced quantity definition, or null. Annotations stay outside. */
  const nullableQuantity = (projected: Record<string, unknown>): Record<string, unknown> => {
    const { title, description, default: fallback, examples, type, ...quantity } = projected;
    const name = `tauNullableQuantity${String(Object.keys(nullableQuantities).length)}`;
    nullableQuantities[name] = { ...quantity, type: (type as unknown[]).find((candidate) => candidate !== 'null') };
    return {
      ...(title === undefined ? {} : { title }),
      ...(description === undefined ? {} : { description }),
      ...(fallback === undefined ? {} : { default: fallback }),
      ...(examples === undefined ? {} : { examples }),
      type: [{ $ref: `#/definitions/${name}` }, 'null'],
    };
  };

  const resolveReference = (reference: string): unknown => {
    let value: unknown = root;
    for (const segment of reference.slice(2).split('/')) {
      if (!isRecord(value)) {
        return undefined;
      }
      value = value[segment.replaceAll('~1', '/').replaceAll('~0', '~')];
    }
    return value;
  };

  const visit = ({ value, mode, instancePointer, emit }: VisitInput): unknown => {
    if (!isRecord(value)) {
      return structuredClone(value);
    }
    const schemaReference = value['$ref'];
    if (typeof schemaReference === 'string') {
      if (Object.keys(value).some((key) => key !== '$ref')) {
        throw new TypeError('NATIVE_PROJECTION_UNSUPPORTED: reference siblings');
      }
      if (/%[0-9A-Fa-f]{2}/u.test(schemaReference)) {
        throw new TypeError('NATIVE_PROJECTION_UNSUPPORTED: percent-encoded bundled reference');
      }
      const target = resolveReference(schemaReference);
      const referenceKey = `${schemaReference}\0${mode}\0${instancePointer}`;
      if (target !== undefined && !traversedReferences.has(referenceKey)) {
        traversedReferences.add(referenceKey);
        visit({ value: target, mode, instancePointer, emit: false });
      }
      return emit ? { type: { $ref: carrierReference(schemaReference) } } : undefined;
    }
    if (mode === 'exact') {
      const words = Object.entries(fieldWords).flatMap(([word, name]) =>
        value[word] === undefined ? [] : [[name, structuredClone(value[word])]],
      );
      if (words.length > 0) {
        fields[instancePointer] = Object.fromEntries(words) as ParameterFieldAuthoring;
      }
    }
    const semantic = Object.keys(value).some((key) => semanticKeywords.has(key));
    if (semantic) {
      if (mode === 'unsupported') {
        throw new TypeError('NATIVE_PROJECTION_UNSUPPORTED: semantic annotation has no exact instance pointer');
      }
      if (mode === 'definition') {
        semanticDefinitions.add(value);
      } else {
        referencedDefinitions.add(value);
        const quantityKind = declaredKind(value);
        const space = value['x-tau-space'];
        const reference = value['x-tau-reference'];
        if (
          declaredUnit(value) !== undefined &&
          (typeof quantityKind === 'string' || typeof space === 'string' || typeof reference === 'string')
        ) {
          bindings[instancePointer] = {
            ...(typeof quantityKind === 'string' ? { quantityKind } : {}),
            ...(space === 'linear' || space === 'difference' || space === 'point' ? { space } : {}),
            ...(typeof reference === 'string' ? { reference } : {}),
          };
        }
      }
    }

    const projected: Record<string, unknown> = {};
    const { format } = value;
    const width = formatWidths && typeof format === 'string' && carrierWidths.has(format) ? format : undefined;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'pattern' || (key === 'format' && width !== undefined)) {
        continue;
      }
      if (key === '$schema' || key.startsWith('x-tau-') || key.startsWith('x-ogc-')) {
        continue;
      }
      if (key === 'dependencies') {
        if (!isRecord(child) || Object.values(child).some((dependency) => !Array.isArray(dependency))) {
          throw new TypeError('NATIVE_PROJECTION_UNSUPPORTED: schema-valued Draft-7 dependencies');
        }
        projected['dependentRequired'] = structuredClone(child);
        continue;
      }
      if (key === 'type') {
        projected[key] = draftTypeToNative(child, width);
        continue;
      }
      if (schemaMapKeywords.has(key) && isRecord(child)) {
        const entries = Object.entries(child).map(([name, schema]) => [
          name,
          visit({
            value: schema,
            mode: key === 'properties' ? mode : 'definition',
            instancePointer:
              key === 'properties' && mode === 'exact' ? `${instancePointer}/${escapePointer(name)}` : instancePointer,
            emit,
          }),
        ]);
        if (entries.length > 0) {
          projected[key === '$defs' ? 'definitions' : key] = Object.fromEntries(entries);
        }
        continue;
      }
      if (schemaArrayKeywords.has(key) && Array.isArray(child)) {
        projected[key] = child.map((schema) => visit({ value: schema, mode, instancePointer, emit }));
        continue;
      }
      if (key === 'additionalItems' && Array.isArray(value['items']) && isRecord(child)) {
        continue;
      }
      if (schemaKeywords.has(key)) {
        if (key === 'items') {
          if (Array.isArray(child)) {
            const { additionalItems } = value;
            const tuple: unknown[] = isRecord(additionalItems) ? [...(child as unknown[]), additionalItems] : child;
            if (tuple.length > 0) {
              projected[key] = visitTuple({
                schemas: tuple,
                mode,
                instancePointer: mode === 'exact' ? `${instancePointer}/*` : instancePointer,
                emit,
              });
            }
          } else {
            projected[key] = visit({
              value: child,
              mode,
              instancePointer: mode === 'exact' ? `${instancePointer}/*` : instancePointer,
              emit,
            });
          }
          continue;
        }
        projected[key] = Array.isArray(child)
          ? child.map((schema) =>
              visit({
                value: schema,
                mode: 'unsupported',
                instancePointer,
                emit,
              }),
            )
          : visit({ value: child, mode: 'unsupported', instancePointer, emit });
        continue;
      }
      projected[key] = structuredClone(child);
    }
    const unit = declaredUnit(value);
    if (typeof unit === 'string') {
      projected['ucumUnit'] = unit;
    }
    const symbol = value['x-tau-symbol'];
    if (typeof symbol === 'string') {
      projected['symbol'] = symbol;
    }
    const symbols = value['x-tau-symbols'];
    if (isRecord(symbols)) {
      projected['symbols'] = structuredClone(symbols);
    }
    if (!emit) {
      return undefined;
    }
    const { type } = projected;
    // ponytail: one non-null type only; a unit on `number | string | null` still fails admission.
    return typeof unit === 'string' && Array.isArray(type) && type.length === 2 && type.includes('null')
      ? nullableQuantity(projected)
      : projected;
  };

  /* A tuple projects to one `items` schema only when its items, and a schema-valued rest
   * (`additionalItems`), project and bind the same, so its bindings address every element (`/*`).
   * Each candidate binds into its own map and traverses references afresh, so one candidate cannot
   * inherit or suppress another's bindings. */
  const visitTuple = ({
    schemas,
    mode,
    instancePointer,
    emit,
  }: Readonly<Omit<VisitInput, 'value'> & { schemas: readonly unknown[] }>): unknown => {
    const outerBindings = bindings;
    const outerReferences = traversedReferences;
    const candidates = schemas.map((schema) => {
      bindings = {};
      traversedReferences = new Set(outerReferences);
      try {
        const item = visit({ value: schema, mode, instancePointer, emit });
        return { item, bindings, traversedReferences };
      } finally {
        bindings = outerBindings;
        traversedReferences = outerReferences;
      }
    });
    const fingerprints = candidates.map(({ item, bindings: itemBindings }) =>
      JSON.stringify([item, Object.entries(itemBindings).toSorted(([a], [b]) => a.localeCompare(b))]),
    );
    if (fingerprints.some((fingerprint) => fingerprint !== fingerprints[0])) {
      throw new TypeError('NATIVE_PROJECTION_UNSUPPORTED: heterogeneous tuple items');
    }
    for (const candidate of candidates) {
      Object.assign(bindings, candidate.bindings);
      for (const reference of candidate.traversedReferences) {
        traversedReferences.add(reference);
      }
    }
    return candidates[0]?.item;
  };

  const schema = visit({
    value: root,
    mode: 'exact',
    instancePointer: '',
    emit: true,
  });
  if (isRecord(schema) && Object.keys(nullableQuantities).length > 0) {
    const definitions = isRecord(schema['definitions']) ? schema['definitions'] : {};
    if (Object.keys(nullableQuantities).some((name) => name in definitions)) {
      throw new TypeError('NATIVE_PROJECTION_UNSUPPORTED: reserved definition name');
    }
    schema['definitions'] = { ...definitions, ...nullableQuantities };
  }
  if (
    isRecord(schema) &&
    schema['type'] === undefined &&
    (Array.isArray(schema['anyOf']) || Array.isArray(schema['oneOf']))
  ) {
    schema['type'] = 'object';
  }
  for (const definition of semanticDefinitions) {
    if (!referencedDefinitions.has(definition)) {
      throw new TypeError('NATIVE_PROJECTION_UNSUPPORTED: semantic annotation in an unreferenced definition');
    }
  }
  return { schema: schema as Record<string, unknown>, bindings, fields };
};

/**
 * Project admitted Draft-07 or 2020-12 schema data, as its `$schema` declares, and native defaults into a pinned
 * parameter declaration.
 * @param input - Schema data, defaults, and caller-owned stable schema identity.
 * @returns An admitted immutable native parameter declaration.
 * @public
 */
export const projectJsonSchemaToParameterDeclaration = (
  input: JsonSchemaParameterDeclarationInput,
): ParameterDeclaration => {
  const { defaults, schema, schemaId, schemaName } = input;
  const schemaRecord = Object.fromEntries(Object.entries(schema));
  admitJsonSchema(withoutStringPatterns(schemaRecord));
  const projection = createProjection(schemaRecord);
  const authoring: ParameterAuthoring = {
    ...(Object.keys(projection.fields).length > 0 && { fields: projection.fields }),
    ...(schemaRecord['x-tau-facts'] !== undefined && {
      facts: structuredClone(schemaRecord['x-tau-facts']) as ParameterAuthoring['facts'],
    }),
  };
  return admitParameterDeclaration({
    schema: {
      ...projection.schema,
      $schema: 'https://json-structure.org/meta/extended/v0/#',
      $id: schemaId,
      $uses: ['JSONSchemaUnits'],
      name: schemaName,
    },
    defaults,
    bindings: projection.bindings,
    ...(Object.keys(authoring).length > 0 && { authoring }),
  });
};
