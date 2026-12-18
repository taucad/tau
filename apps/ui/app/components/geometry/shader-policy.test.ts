// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { shaderEvidence, shaderRiskCapabilities, shaderSites } from '#components/geometry/shader-policy.js';

const repositoryRoot = existsSync(join(process.cwd(), 'apps', 'ui'))
  ? process.cwd()
  : resolve(process.cwd(), '..', '..');
const appRoot = join(repositoryRoot, 'apps', 'ui', 'app');
const productionRoots = [
  join(appRoot, 'components', 'geometry'),
  join(appRoot, 'components', 'printer'),
  join(repositoryRoot, 'packages', 'viewer', 'src'),
];

const productionFiles = productionRoots.flatMap((root) => {
  const files: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) {
        if (entry !== '__shader-snapshots__') {
          visit(path);
        }
      } else if (/\.(?:ts|tsx)$/.test(entry) && !/\.test\.(?:ts|tsx)$/.test(entry)) {
        files.push(path);
      }
    }
  };
  visit(root);
  return files;
});

/** Shader modules are named by their repository-relative path: they live in the app and in `@taucad/viewer`. */
const aliasFor = (path: string): string => relative(repositoryRoot, path).replaceAll('\\', '/');
const registeredModules = shaderSites.flatMap(({ modules }) => [...modules]);
const registeredHelpers = shaderSites.flatMap((site) => ('helpers' in site ? [...site.helpers] : []));
const discoveredControlModules = new Set<string>();
const rawShaderModules = new Set<string>();
const customConstructors = new Set([
  'ShaderMaterial',
  'MeshBasicNodeMaterial',
  'PointsNodeMaterial',
  'NodeMaterial',
  'ThreeRenderPipeline',
  'EffectComposer',
  'N8AOPostPass',
]);
const controlAssignments = new Set([
  'onBeforeCompile',
  'colorNode',
  'positionNode',
  'depthNode',
  'outputNode',
  'maskNode',
]);

/** Whether a module authors shader control, and whether it escapes to raw WGSL or GLSL. */
const discover = (path: string, text: string): { control: boolean; raw: boolean } => {
  const found = { control: false, raw: false };
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node)) {
      const name = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name.text
        : node.expression.getText(source);
      if (customConstructors.has(name)) {
        found.control = true;
      }
      if (name === 'RawShaderMaterial') {
        found.raw = true;
      }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const { left } = node;
      if (ts.isPropertyAccessExpression(left) && controlAssignments.has(left.name.text)) {
        found.control = true;
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === 'wgslFn' || node.expression.text === 'glslFn')
    ) {
      found.raw = true;
    }
    if (ts.isClassDeclaration(node)) {
      const base =
        node.heritageClauses?.flatMap(({ types }) => types.map(({ expression }) => expression.getText(source))) ?? [];
      if (base.includes('Pass') || base.includes('ThreeLine2NodeMaterial')) {
        found.control = true;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
};

for (const path of productionFiles) {
  const { control, raw } = discover(path, readFileSync(path, 'utf8'));
  if (control) {
    discoveredControlModules.add(aliasFor(path));
  }
  if (raw) {
    rawShaderModules.add(aliasFor(path));
  }
}

describe('shader policy inventory', () => {
  it('registers every AST-discovered custom shader/pass module exactly once', () => {
    expect(new Set(registeredModules).size).toBe(registeredModules.length);
    expect([...discoveredControlModules].sort()).toEqual(
      registeredModules.filter((module) => module !== 'packages/viewer/src/graphics/three/scene-overlay.tsx').sort(),
    );
  });

  it('should discover a module whose only shader control is a mask node', () => {
    expect(discover('mask.ts', 'material.maskNode = clip.mask;')).toEqual({
      control: true,
      raw: false,
    });
  });

  it('resolves every registered module', () => {
    const implementations = [...registeredModules, ...registeredHelpers];
    expect(new Set(implementations).size).toBe(implementations.length);
    for (const module of implementations) {
      expect(existsSync(join(repositoryRoot, module))).toBe(true);
    }
  });

  it('maps every declared risk to named, existing test evidence', () => {
    for (const site of shaderSites) {
      const required = new Set(site.risks.flatMap((risk) => shaderRiskCapabilities[risk]));
      const siteEvidence: Partial<Record<string, readonly string[]>> = shaderEvidence[site.id];
      for (const capability of required) {
        const records = siteEvidence[capability];
        expect(records, `${site.id} lacks ${capability}`).toBeDefined();
        for (const record of records ?? []) {
          const separator = record.indexOf('::');
          const path = join(repositoryRoot, record.slice(0, separator));
          const testName = record.slice(separator + 2);
          expect(existsSync(path), record).toBe(true);
          expect(readFileSync(path, 'utf8'), record).toContain(testName);
        }
      }
      if (site.backends.length > 1) {
        expect(siteEvidence['backend-differential']).toBeDefined();
      }
    }
  });

  it('has no unreviewed raw WGSL/GLSL escape site', () => {
    // A field module site compiles project WGSL by design, and the BRep table presenter's static Tau WGSL enters
    // through code nodes by policy (rule 10); their raw text is reviewed as the site, not as an escape.
    const reviewedWgslAuthoring = new Set(['field-module', 'brep-table-static']);
    const fieldModuleSites = new Set<string>(
      shaderSites.flatMap((site) =>
        'authoring' in site && (site.authoring as readonly string[]).some((kind) => reviewedWgslAuthoring.has(kind))
          ? [...site.modules]
          : [],
      ),
    );
    expect([...rawShaderModules].filter((module) => !fieldModuleSites.has(module))).toEqual([]);
  });
});
