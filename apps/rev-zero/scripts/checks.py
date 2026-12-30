#!/usr/bin/env python3
"""Exports an assembly with its checks and looks at it with OpenUSD's own reader and rules.

Every part of the model has to lead to its checks and back, and the rules that `usdchecker` applies may find nothing in the
layer with the checks that they do not find in the model alone.

    pip install usd-core
    scripts/checks.py                                      the kitchen scale
    scripts/checks.py <folder of an assembly> <entry>      another one
"""
import pathlib
import subprocess
import sys
import tempfile

from pxr import Usd, UsdGeom, UsdValidation

root = pathlib.Path(__file__).resolve().parent.parent
folder, entry = sys.argv[1:3] if len(sys.argv) > 2 else (root / "content/examples/kitchen-scale", "kitchen-scale.usda")


def told(stage):
    """What the rules say of a stage. The file that each says it of is left out, or the two could not be compared."""
    rules = UsdValidation.ValidationRegistry().GetOrLoadAllValidators()
    found = UsdValidation.ValidationContext(rules).Validate(stage)
    sites = lambda error: tuple(sorted(str(site.GetPrim().GetPath()) for site in error.GetSites() if site.IsPrim()))
    return {(error.GetName(), sites(error), error.GetMessage().replace(stage.GetRootLayer().identifier, "")) for error in found}


with tempfile.TemporaryDirectory() as place:
    out = pathlib.Path(place)
    command = ["cargo", "run", "--quiet", "--example", "checks", "--", str(pathlib.Path(folder).resolve()), entry, str(out)]
    subprocess.run(command, cwd=root / "core", check=True)
    alone, checked = Usd.Stage.Open(str(out / "model.usdz")), Usd.Stage.Open(str(out / "checks.usda"))
    assert not checked.GetCompositionErrors(), checked.GetCompositionErrors()

    # The model in it is the model.
    assert checked.GetDefaultPrim().GetPath() == alone.GetDefaultPrim().GetPath()
    assert UsdGeom.GetStageUpAxis(checked) == UsdGeom.GetStageUpAxis(alone)
    assert UsdGeom.GetStageMetersPerUnit(checked) == UsdGeom.GetStageMetersPerUnit(alone)
    box = lambda stage: UsdGeom.BBoxCache(Usd.TimeCode.Default(), ["default", "render"]).ComputeWorldBound(stage.GetDefaultPrim()).ComputeAlignedRange()
    assert box(checked) == box(alone) and not box(alone).IsEmpty()

    checks = checked.GetPrimAtPath("/Checks")
    parts = checks.GetRelationship("tau:checks:parts").GetTargets()
    count = 0
    for path in parts:
        part = checked.GetPrimAtPath(path)
        assert part.GetTypeName() == alone.GetPrimAtPath(path).GetTypeName() != "", path
        assert "TauCheckedAPI" in part.GetPrimTypeInfo().GetAppliedAPISchemas() or "TauCheckedAPI" in part.GetMetadata("apiSchemas").GetAppliedItems(), path
        for test in part.GetRelationship("tau:checks").GetTargets():
            assert path in checked.GetPrimAtPath(test).GetRelationship("tau:check:of").GetTargets(), test
            count += 1
    assert count == sum(len(test.GetRelationship("tau:check:of").GetTargets()) for test in checks.GetChildren()) > 0

    new = told(checked) - told(alone)
    for name, sites, message in sorted(new):
        print(f"{name}: {', '.join(sites)}: {message}")
    print(f"{entry}: {len(parts)} parts and {len(checks.GetChildren())} checks lead to each other, and OpenUSD's rules find {len(new)} new faults ({len(told(alone))} in the model alone)")
    sys.exit(1 if new else 0)
