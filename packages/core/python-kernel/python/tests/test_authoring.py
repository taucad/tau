"""What the reader finds in each model of `documents/`, against committed readings.

`FORMAL_UPDATE=1` rewrites them, for a person to read before they are committed. `python-parameters.conformance.test.ts`
turns the same readings into documents and compares those with the ones other languages give.
"""

from __future__ import annotations

import json
import os
import sys
import unittest
from pathlib import Path

PYTHON_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PYTHON_ROOT))

from taucad import params
from tau_kernel import analyzer

IDENTITY = analyzer.ParameterSchemaIdentity(id="urn:taucad:test:parameters", name="TestParameters")
DOCUMENTS = Path(__file__).resolve().parent / "documents"
HEAD = "from dataclasses import dataclass\nfrom taucad.params import mm\n"
PARAMS = "@dataclass(frozen=True)\nclass Params:\n    width: float = "


def read(source: str) -> dict[str, object]:
    return analyzer.analyze_source(source, IDENTITY)


class AuthoringConformance(unittest.TestCase):
    maxDiff = None

    def test_readings(self) -> None:
        names = sorted(path.relative_to(DOCUMENTS).as_posix() for path in DOCUMENTS.rglob("*.py"))
        found = {}
        for name in names:
            analysis = read((DOCUMENTS / name).read_text(encoding="utf-8"))
            found[name] = {"defaults": analysis["defaultParameters"], "reading": analysis["reading"]}
        golden = DOCUMENTS / "readings.json"
        text = json.dumps(found, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
        if os.environ.get("FORMAL_UPDATE") == "1":
            golden.write_text(text, encoding="utf-8")
        self.assertEqual(json.loads(text), json.loads(golden.read_text(encoding="utf-8")))

    def test_the_running_model_gets_plain_numbers(self) -> None:
        self.assertEqual(params.inch(2, (1, 3), step=1), 50.8)
        self.assertEqual(params.one_of("matte", ["matte", "gloss"]), "matte")
        self.assertEqual(params.solve(3, 40, 60), 40)

    def test_a_model_without_facts_or_with_facts_worked_out(self) -> None:
        self.assertEqual(read(f"{HEAD}{PARAMS}mm(2)\n")["reading"]["facts"], [])
        for facts in ("def facts(p):\n    return dict(p)\n", "def facts():\n    global x\n    return {}\n"):
            reading = read(f"{HEAD}{PARAMS}mm(2)\n{facts}")["reading"]
            self.assertEqual([note["code"] for note in reading["notes"]], ["READ_WHEN_IT_RUNS"])

    def test_values_that_double_at_every_step_end(self) -> None:
        chain = "b0 = 1\n" + "".join(f"b{i} = b{i - 1} + b{i - 1}\n" for i in range(1, 50))
        facts = "def facts(p):\n    return {'far': p.width + b49}\n"
        term = read(f"{HEAD}{chain}{PARAMS}mm(2)\n{facts}")["reading"]["facts"][0]["term"]
        self.assertEqual(term[:2], ["+", ["p", "width"]])
        deep = "b0 = 1\n" + "".join(f"b{i} = -b{i - 1}\n" for i in range(1, 90))
        with self.assertRaisesRegex(analyzer.AnalysisIssue, "known without running the model"):
            read(f"{HEAD}{deep}{PARAMS}mm(b89)\n")

    def test_what_stops_the_model(self) -> None:
        for source, message in (
            (f"{HEAD}{PARAMS}mm(size())\n", "known without running the model"),
            (f"{HEAD}{PARAMS}mm(2)\n__tau__ = {{'parameters': {{'width': {{'unit': 'mm'}}}}}}\n", "not in both"),
        ):
            with self.assertRaisesRegex(analyzer.AnalysisIssue, message):
                read(source)


if __name__ == "__main__":
    unittest.main()
