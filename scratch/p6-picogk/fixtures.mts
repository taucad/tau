/**
 * P5 C6 + SG-0 + SG-1 fixture set and edit scripts for PicoGK (PicoVoxel compute-reuse charter, D5, D7, RQ6).
 *
 * Each fixture is copied from the pinned Tau worktree into a scratch project before a run; nothing in Tau is edited.
 * An edit is a parameter change or a source-text replacement that must match exactly once.
 *
 * Every run adds one helper file, `P5Probe.cs` (below), and the `probe` replacements: they print `[p5] <tag>` lines
 * with a wall timestamp, the elapsed time since the previous mark and the kernel's own compute-run counters (`Hits`,
 * `NativeCalls`, `Clones`, `Applied`, `Captures`, `Encodes`, `InputDigests`, `Bypasses`, resident count and native
 * bytes), read by reflection from the `TauComputeRun` that `Library.TauComputeReuse` holds. The probe reads only; a
 * `--pristine` run omits it and is compared byte for byte with the probed run of the same arm.
 */
export type SourceEdit = { readonly file: string; readonly from: string; readonly to: string };
export type Edit =
  | { readonly id: string; readonly kind: 'param'; readonly parameters: Record<string, unknown>; readonly why: string }
  | { readonly id: string; readonly kind: 'source'; readonly edits: readonly SourceEdit[]; readonly why: string };

export type Fixture = {
  readonly name: string;
  /** Directory under the worktree, and the subdirectories copied (with every file) or the .cs-only roots. */
  readonly copy: ReadonlyArray<{ readonly from: string; readonly csOnly?: boolean }>;
  readonly mainFile: string;
  readonly base: Record<string, unknown>;
  readonly leaf?: Edit;
  readonly unrelated: Edit;
  readonly agent: Edit;
  readonly ideal: Record<string, string>;
  readonly probe: readonly SourceEdit[];
};

export const probeFile = `// P5 measurement probe (scratch copy only). Reads the kernel's compute-run counters by reflection; changes nothing.
using System;
using System.Collections;
using System.Diagnostics;
using System.Reflection;
using PicoGK;

public static class P5Probe
{
    static readonly string[] Names = { "Hits", "NativeCalls", "Clones", "Applied", "Captures", "Encodes", "InputDigests", "Bypasses" };
    static readonly Stopwatch Watch = Stopwatch.StartNew();
    static double last;
    static long[] previous = new long[Names.Length];
    const BindingFlags Any = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public;

    static object? Run()
    {
        try { return typeof(Library).GetProperty("TauComputeReuse", Any)?.GetValue(Library.oLibrary()); }
        catch { return null; }
    }

    static long[] Counters(object? run)
    {
        var values = new long[Names.Length];
        if (run is null) return values;
        var type = run.GetType();
        for (int i = 0; i < Names.Length; i++) values[i] = Convert.ToInt64(type.GetField(Names[i], Any)?.GetValue(run) ?? 0L);
        return values;
    }

    static string Residents(object? run)
    {
        if (run is null) return "residents=- nativeBytes=-";
        var type = run.GetType();
        var residents = type.GetField("residents", Any)?.GetValue(run) as ICollection;
        var native = type.GetField("nativeBytes", Any)?.GetValue(run);
        return $"residents={residents?.Count ?? -1} nativeBytes={native ?? -1}";
    }

    public static void Mark(string tag)
    {
        var run = Run();
        var now = Watch.Elapsed.TotalMilliseconds;
        var counters = Counters(run);
        var delta = new string[Names.Length];
        for (int i = 0; i < Names.Length; i++) delta[i] = $"{Names[i]}={counters[i] - previous[i]}";
        Console.WriteLine($"[p5] mark {tag.Replace(' ', '_')} epochMs={DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()} ms={now - last:F2} reuse={(run is null ? "off" : "on")} {string.Join(' ', delta)} {Residents(run)}");
        previous = counters;
        last = now;
    }

    public static void Begin()
    {
        previous = new long[Names.Length];
        last = Watch.Elapsed.TotalMilliseconds;
        var run = Run();
        var counters = Counters(run);
        var total = new string[Names.Length];
        for (int i = 0; i < Names.Length; i++) total[i] = $"{Names[i]}={counters[i]}";
        Console.WriteLine($"[p5] begin epochMs={DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()} reuse={(run is null ? "off" : "on")} {string.Join(' ', total)} {Residents(run)}");
        previous = counters;
    }

    public static void End()
    {
        Mark("tail");
        var run = Run();
        var counters = Counters(run);
        var total = new string[Names.Length];
        for (int i = 0; i < Names.Length; i++) total[i] = $"{Names[i]}={counters[i]}";
        Console.WriteLine($"[p5] end epochMs={DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()} reuse={(run is null ? "off" : "on")} {string.Join(' ', total)} {Residents(run)}");
    }
}
`;

const examples = 'libs/tau-examples/src/kernels/picogk';
const fixturesRoot = 'packages/plugins/picogk/dotnet/fixtures';

export const fixtures: Record<string, Fixture> = {
  'boolean-shell': {
    name: 'boolean-shell',
    copy: [{ from: `${examples}/boolean-shell` }],
    mainFile: 'main.cs',
    base: {},
    unrelated: {
      id: 'b',
      kind: 'source',
      edits: [{ file: 'main.cs', from: '"ef9f27"', to: '"2f9fef"' }],
      why: 'Material colour literal only: no voxel operation changes, so every operation should hit.',
    },
    agent: {
      id: 'c',
      kind: 'source',
      edits: [{ file: 'main.cs', from: 'Voxels.voxSphere(Vector3.Zero, 20.0f)', to: 'Voxels.voxSphere(Vector3.Zero, 19.0f)' }],
      why: 'Inner sphere radius 20 -> 19: the outer sphere is unchanged; inner sphere and difference recompute.',
    },
    ideal: { b: 'none (3 hits)', c: 'inner sphere + difference (outer hits)' },
    probe: [
      { file: 'main.cs', from: 'Library.Go(0.7f, () =>\n{\n', to: 'Library.Go(0.7f, () =>\n{\n    P5Probe.Begin();\n' },
      { file: 'main.cs', from: 'Voxels.voxSphere(Vector3.Zero, 24.0f);', to: 'Voxels.voxSphere(Vector3.Zero, 24.0f); P5Probe.Mark("outer");' },
      { file: 'main.cs', from: 'Voxels.voxSphere(Vector3.Zero, 20.0f);', to: 'Voxels.voxSphere(Vector3.Zero, 20.0f); P5Probe.Mark("inner");' },
      { file: 'main.cs', from: 'var shell = outer - inner;', to: 'var shell = outer - inner; P5Probe.Mark("difference");' },
      { file: 'main.cs', from: 'Library.oViewer().Add(shell);', to: 'Library.oViewer().Add(shell); P5Probe.End();' },
    ],
  },
  'parameterized-sphere': {
    name: 'parameterized-sphere',
    copy: [{ from: `${examples}/parameterized-sphere` }],
    mainFile: 'main.cs',
    base: { VoxelSizeMm: 1, RadiusMm: 20, Color: '4f7dd9' },
    leaf: {
      id: 'a',
      kind: 'param',
      parameters: { RadiusMm: 18 },
      why: 'RadiusMm feeds the only operation: a full miss is the ideal.',
    },
    unrelated: {
      id: 'b',
      kind: 'param',
      parameters: { Color: 'd94f4f' },
      why: 'Colour parameter: geometry unchanged, the sphere should hit.',
    },
    agent: {
      id: 'c',
      kind: 'source',
      edits: [{ file: 'main.cs', from: 'Params.Color, 0.2f, 0.7f', to: 'Params.Color, 0.3f, 0.7f' }],
      why: 'Material metallic literal: geometry unchanged, the sphere should hit.',
    },
    ideal: { a: 'sphere', b: 'none', c: 'none' },
    probe: [
      { file: 'main.cs', from: 'Library.Go(Params.VoxelSizeMm, () =>\n{\n', to: 'Library.Go(Params.VoxelSizeMm, () =>\n{\n    P5Probe.Begin();\n' },
      { file: 'main.cs', from: 'Voxels.voxSphere(Vector3.Zero, Params.RadiusMm);', to: 'Voxels.voxSphere(Vector3.Zero, Params.RadiusMm); P5Probe.Mark("sphere");' },
      { file: 'main.cs', from: 'Library.oViewer().Add(sphere);', to: 'Library.oViewer().Add(sphere); P5Probe.End();' },
    ],
  },
  turbofan: {
    name: 'turbofan',
    copy: [{ from: `${examples}/turbofan` }],
    mainFile: 'main.cs',
    base: { VoxelSizeMm: 0.5, Cutaway: true, Component: '', ChordSamples: 24, SpanStations: 5 },
    leaf: {
      id: 'a',
      kind: 'param',
      parameters: { SpanStations: 6 },
      why: 'Blade span stations 5 -> 6: only the 34 blade kinds (their instances) change; rings, boxes and plates do not.',
    },
    unrelated: {
      id: 'b',
      kind: 'source',
      edits: [{ file: 'assembly.json', from: '"color": "d4e2eb"', to: '"color": "d4e2ec"' }],
      why: 'One part colour in the non-.cs asset: no geometry changes.',
    },
    agent: {
      id: 'c',
      kind: 'source',
      edits: [{ file: 'main.cs', from: 'mesh.nAddVertex(center + point * size / 2)', to: 'mesh.nAddVertex(center + point * size * 0.49f)' }],
      why: 'Box outer half-size 0.5 -> 0.49: the 22 box parts change, 2,151 parts do not.',
    },
    ideal: { a: 'blade parts only', b: 'none', c: '22 box parts' },
    probe: [
      {
        file: 'main.cs',
        from: 'Library.Go(Params.VoxelSizeMm, Engine.Build);',
        to: 'Library.Go(Params.VoxelSizeMm, () => { P5Probe.Begin(); Engine.Build(); P5Probe.End(); });',
      },
    ],
  },
  'rover-wheel': {
    name: 'rover-wheel',
    copy: [
      { from: `${fixturesRoot}/helix-heat-exchanger/ShapeKernel`, csOnly: true },
      { from: `${fixturesRoot}/rover-wheel`, csOnly: true },
    ],
    mainFile: 'Program.cs',
    base: {},
    unrelated: {
      id: 'b',
      kind: 'source',
      edits: [{ file: 'RoverWheel/Wheels/Wheel_01.cs', from: 'm_fOuterRadius      = 120;', to: 'm_fOuterRadius      = 121;' }],
      why: 'A literal in Wheel_01, a preset the delivered Wheel_02 never constructs: nothing delivered changes.',
    },
    agent: {
      id: 'c',
      kind: 'source',
      edits: [{ file: 'RoverWheel/Wheels/Wheel_02.cs', from: 'new RectHoles(sLayer_03, 10, 2)', to: 'new RectHoles(sLayer_03, 12, 2)' }],
      why: 'Layer 0.6-0.8 hole count 10 -> 12, as C6 edit (c): that layer and the unions after it.',
    },
    ideal: { b: 'none', c: 'rectHoles 0.6-0.8 + the unions from union 3 on' },
    probe: [
      {
        file: 'Program.cs',
        from: 'Library.Go(1f, WheelShowCase.PresetWheelTask);',
        to: 'Library.Go(1f, () => { P5Probe.Begin(); WheelShowCase.PresetWheelTask(); P5Probe.End(); });',
      },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: 'oTread.voxGetProfile();', to: 'oTread.voxGetProfile(); P5Probe.Mark("tread");' },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: 'oElements_01.voxConstruct();', to: 'oElements_01.voxConstruct(); P5Probe.Mark("rectHoles 0.02-0.2");' },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: 'oElements_02.voxConstruct();', to: 'oElements_02.voxConstruct(); P5Probe.Mark("rosettaStruts 0.2-0.6");' },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: 'oElements_03.voxConstruct();', to: 'oElements_03.voxConstruct(); P5Probe.Mark("rectHoles 0.6-0.8");' },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: 'oElements_04.voxConstruct();', to: 'oElements_04.voxConstruct(); P5Probe.Mark("rosettaStruts 0.8-0.9");' },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: 'oElements_05.voxConstruct();', to: 'oElements_05.voxConstruct(); P5Probe.Mark("rectHoles 0.9-1");' },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: 'voxGetLayer(0f, 0.02f);', to: 'voxGetLayer(0f, 0.02f); P5Probe.Mark("hub layer");' },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: '+= voxStruts_01;', to: '+= voxStruts_01; P5Probe.Mark("union 1");' },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: '+= voxStruts_02;', to: '+= voxStruts_02; P5Probe.Mark("union 2");' },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: '+= voxStruts_03;', to: '+= voxStruts_03; P5Probe.Mark("union 3");' },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: '+= voxStruts_04;', to: '+= voxStruts_04; P5Probe.Mark("union 4");' },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: '+= voxStruts_05;', to: '+= voxStruts_05; P5Probe.Mark("union 5");' },
      { file: 'RoverWheel/Wheels/Wheel_02.cs', from: '+= voxTread;', to: '+= voxTread; P5Probe.Mark("union tread");' },
    ],
  },
};
