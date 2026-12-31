"""Reads what a model says about its numbers with `taucad.params`, and its `facts`. Nothing is imported or run.

The result is plain JSON that `@taucad/params/python` completes and turns into the document every language gives.
"""

from __future__ import annotations

import ast
import math
import re
from collections.abc import Callable
from typing import Any

from taucad.params import SIZES

PARAMS_MODULE = "taucad.params"
MEASURES = {"mass", "volume", "capacity", "area", "size.x", "size.y", "size.z"}
MATH = {"min", "max", "abs", "round", "sqrt", "sin", "cos", "tan", "hypot", "floor", "ceil"}
OPERATORS: dict[type[ast.AST], str] = {
    ast.Add: "+",
    ast.Sub: "-",
    ast.Mult: "*",
    ast.Div: "/",
    ast.Mod: "%",
    ast.Pow: "^",
    ast.LtE: "<=",
    ast.GtE: ">=",
    ast.Lt: "<",
    ast.Gt: ">",
    ast.Eq: "==",
    ast.NotEq: "!=",
    ast.And: "&&",
    ast.Or: "||",
}
ARITHMETIC: dict[type[ast.AST], Callable[[float, float], float]] = {
    ast.Add: lambda a, b: a + b,
    ast.Sub: lambda a, b: a - b,
    ast.Mult: lambda a, b: a * b,
    ast.Div: lambda a, b: a / b if b else float("inf"),
}
OPTIONS = ("step", "changes")
MAX_DEPTH = 60
# Values made of values made of values double at every step, so the whole reading has an end.
MAX_STEPS = 20_000

Term = list[Any]
Scope = dict[str, Term]


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _finite(value: Any) -> Any:
    """JSON has no infinity: an open end of a range is `None`, and so is a value that is no number at all."""
    return None if isinstance(value, float) and not math.isfinite(value) else value


class AuthoringReader:
    """One model's names, and what was found in it."""

    def __init__(self, tree: ast.Module, source: str) -> None:
        self.lines = source.splitlines()
        self.helpers: dict[str, str] = {}
        self.values: dict[str, ast.expr] = {}
        self.functions: dict[str, ast.FunctionDef] = {}
        self.problems: list[dict[str, Any]] = []
        self.notes: list[dict[str, Any]] = []
        self.steps = 0
        for node in tree.body:
            if isinstance(node, ast.ImportFrom) and node.module == PARAMS_MODULE:
                self.helpers.update({name.asname or name.name: name.name for name in node.names})
            elif isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                self.values[node.targets[0].id] = node.value
            elif isinstance(node, ast.FunctionDef):
                self.functions[node.name] = node

    @property
    def is_authored(self) -> bool:
        return bool(self.helpers) or "facts" in self.functions

    def is_spent(self, depth: int) -> bool:
        self.steps += 1
        return depth > MAX_DEPTH or self.steps > MAX_STEPS

    def wrong(self, code: str, node: ast.AST, message: str, **more: Any) -> None:
        self.problems.append({"code": code, "line": getattr(node, "lineno", 1), "message": message, **more})

    def helper(self, node: ast.AST | None) -> str | None:
        """Which function of `taucad.params` a call is to."""
        return self.helpers.get(node.func.id) if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) else None

    def literal(self, node: ast.AST | None, depth: int = 0) -> Any:
        """A value that is known without running the model, or `None`."""
        if self.is_spent(depth):
            return None
        if isinstance(node, ast.Constant):
            return node.value
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
            value = self.literal(node.operand, depth + 1)
            return -value if _is_number(value) else None
        if isinstance(node, (ast.Tuple, ast.List)):
            return [self.literal(item, depth + 1) for item in node.elts]
        if isinstance(node, ast.Name):
            return self.literal(self.values.get(node.id), depth + 1)
        if isinstance(node, ast.Attribute):
            return float("inf") if ast.unparse(node) == "math.inf" else None
        if isinstance(node, ast.BinOp) and type(node.op) in ARITHMETIC:
            left, right = self.literal(node.left, depth + 1), self.literal(node.right, depth + 1)
            return ARITHMETIC[type(node.op)](left, right) if _is_number(left) and _is_number(right) else None
        return None

    def amount(self, node: ast.expr, name: str) -> dict[str, Any]:
        """`mm(100, (80, 160), step=1)`, `one_of("matte", ["matte", "gloss"])` or a plain value."""
        if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Name) or not node.args:
            return {"value": _finite(self.literal(node))}
        helper = self.helper(node)
        value = _finite(self.literal(node.args[0]))
        if helper == "one_of":
            return {"value": value, **self._choices(node)}
        if helper not in SIZES:
            word = node.func.id
            is_missing = word in SIZES
            self.wrong(
                "NO_SUCH_UNIT",
                node,
                f"{word} is not imported. Add it to the import from {PARAMS_MODULE}" if is_missing else "",
                **({} if is_missing else {"word": word, "given": value}),
            )
            return {"value": value}
        found: dict[str, Any] = {"value": value, "unit": helper}
        if len(node.args) > 1:
            limits = self.literal(node.args[1])
            if isinstance(limits, list) and len(limits) == 2 and all(map(_is_number, limits)):
                found["range"] = [_finite(limit) for limit in limits]
            else:
                message = f"The range of {name} should be two plain numbers, as in {helper}({value}, (1, 10))"
                self.wrong("RANGE_NOT_READ", node.args[1], message)
        for option in node.keywords:
            if option.arg in OPTIONS:
                found[option.arg] = _finite(self.literal(option.value))
            else:
                message = f"{name} has no option “{option.arg}”. There are: {', '.join(OPTIONS)}"
                self.wrong("NO_SUCH_OPTION", node, message)
        return found

    def _choices(self, node: ast.Call) -> dict[str, Any]:
        given = node.args[1] if len(node.args) > 1 else None
        if isinstance(given, ast.Dict):
            pairs = zip(given.keys, given.values, strict=True)
            choices = [{"value": self.literal(key), "label": self.literal(label)} for key, label in pairs]
        else:
            choices = [{"value": value} for value in self.literal(given) or []]
        unit = self.literal(node.args[2]) if len(node.args) > 2 else None
        return {"choices": choices, **({"unit": unit} if unit else {})}

    def words(self, line: int) -> tuple[str, str | None]:
        """The comment above a line, and a `# [Group]` over it."""
        said: list[str] = []
        at = line - 2
        while at >= 0 and (match := re.match(r"\s*#\s?(.*)$", self.lines[at])):
            text = match[1].strip()
            if named := re.fullmatch(r"\[([^\]]+)\]", text):
                return " ".join(said), named[1].strip()
            said.insert(0, text)
            at -= 1
        return " ".join(said), None

    def facts(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """The worked-out values and rules, and the targets."""
        function = self.functions.get("facts")
        facts: list[dict[str, Any]] = []
        targets: list[dict[str, Any]] = []
        if function is None:
            return facts, targets
        names = [argument.arg for argument in function.args.args]
        terms = TermReader(self, *[*names, "", ""][:2])
        scope: Scope = {}
        given = terms.result(function, scope, 0)
        if not isinstance(given, ast.Dict):
            message = "facts is read when it runs"
            self.notes.append({"code": "READ_WHEN_IT_RUNS", "line": function.lineno, "message": message})
            return facts, targets
        for key, node in zip(given.keys, given.values, strict=True):
            name = self.literal(key)
            if not isinstance(name, str):
                continue
            if self.helper(node) != "solve":
                facts.append({"name": name, "line": node.lineno, "term": terms.read(node, scope)})
            elif isinstance(node, ast.Call) and len(node.args) == 3:
                free = terms.read(node.args[0], scope)
                targets.append(
                    {
                        "name": name,
                        "line": node.lineno,
                        "description": self.words(node.lineno)[0],
                        "free": free[1] if free[0] == "p" else None,
                        "measured": terms.read(node.args[1], scope),
                        "wanted": self.amount(node.args[2], name),
                    }
                )
            else:
                message = (
                    f"“{name}” is a target and needs three things: solve(p.wall, made.mass, grams(200)) – what may "
                    "change, what is measured, and how much you want"
                )
                self.wrong("NOTHING_FREE", node, message)
        return facts, targets


class TermReader:
    """Turns the expressions of `facts` into the formulas every language shares."""

    def __init__(self, reader: AuthoringReader, settings: str, made: str) -> None:
        self.reader = reader
        self.settings = settings
        self.made = made

    def result(self, function: ast.FunctionDef, scope: Scope, depth: int) -> ast.expr | None:
        """What a function of plain assignments gives back, with their names in `scope`."""
        for statement in function.body:
            if isinstance(statement, ast.Return):
                return statement.value
            if isinstance(statement, ast.Assign) and isinstance(statement.targets[0], ast.Name):
                scope[statement.targets[0].id] = self.read(statement.value, scope, depth + 1)
            elif not (isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Constant)):
                return None
        return None

    def read(self, node: ast.AST, scope: Scope, depth: int = 0) -> Term:
        """One formula. What cannot be read keeps its text and the parameters in it."""
        if self.reader.is_spent(depth):
            return ["opaque", ast.unparse(node)]
        found = self._read(node, scope, lambda child: self.read(child, scope, depth + 1), depth)
        return found or ["opaque", ast.unparse(node), *self._parameters(node)]

    def _parameters(self, node: ast.AST) -> list[Term]:
        return [
            ["p", child.attr]
            for child in ast.walk(node)
            if isinstance(child, ast.Attribute) and isinstance(child.value, ast.Name) and child.value.id == self.settings
        ]

    def _read(self, node: ast.AST, scope: Scope, go: Callable[[ast.AST], Term], depth: int) -> Term | None:
        if isinstance(node, ast.Constant):
            return ["n", node.value] if _is_number(_finite(node.value)) else None
        if isinstance(node, ast.UnaryOp):
            return self._unary(node, go)
        if isinstance(node, ast.BinOp):
            operator = OPERATORS.get(type(node.op))
            return [operator, go(node.left), go(node.right)] if operator else None
        if isinstance(node, ast.BoolOp):
            return self._joined(OPERATORS[type(node.op)], [go(value) for value in node.values])
        if isinstance(node, ast.Compare):
            sides = [node.left, *node.comparators]
            pairs = zip(node.ops, sides, sides[1:], strict=False)
            parts = [[OPERATORS.get(type(operator)), go(a), go(b)] for operator, a, b in pairs]
            return self._joined("&&", parts) if all(part[0] for part in parts) else None
        if isinstance(node, ast.IfExp):
            return ["?", go(node.test), go(node.body), go(node.orelse)]
        if isinstance(node, ast.Name):
            value = self.reader.values.get(node.id)
            return scope.get(node.id) or (go(value) if value else None)
        if isinstance(node, ast.Attribute):
            return self._attribute(node)
        if isinstance(node, ast.Call):
            return self._call(node, go, depth)
        return None

    @staticmethod
    def _unary(node: ast.UnaryOp, go: Callable[[ast.AST], Term]) -> Term | None:
        inner = go(node.operand)
        if isinstance(node.op, ast.USub):
            return ["n", -inner[1]] if inner[0] == "n" and len(inner) == 2 else ["-", inner]
        return ["!", inner] if isinstance(node.op, ast.Not) else None

    @staticmethod
    def _joined(operator: str, parts: list[Term]) -> Term:
        found = parts[0]
        for part in parts[1:]:
            found = [operator, found, part]
        return found

    def _attribute(self, node: ast.Attribute) -> Term | None:
        text = ast.unparse(node)
        if text == "math.pi":
            return ["pi"]
        path: list[str] = []
        at: ast.expr = node
        while isinstance(at, ast.Attribute):
            path.insert(0, at.attr)
            at = at.value
        measure = ".".join(path)
        if isinstance(at, ast.Name) and at.id == self.settings:
            return ["p", measure]
        if measure not in MEASURES:
            return None
        if isinstance(at, ast.Name) and at.id == self.made:
            return ["made", measure]
        if isinstance(at, ast.Call) and ast.unparse(at.func) == f"{self.made}.part" and at.args:
            return ["made", measure, self.reader.literal(at.args[0])]
        return None

    def _call(self, node: ast.Call, go: Callable[[ast.AST], Term], depth: int) -> Term | None:
        name = ast.unparse(node.func).removeprefix("math.")
        if not node.args or node.keywords:
            return None
        if name in MATH:
            return ["call", name, *map(go, node.args)]
        if name == "len":
            return ["call", "length", go(node.args[0])]
        if name == "radians":
            return ["/", ["*", go(node.args[0]), ["pi"]], ["n", 180]]
        helper = self.reader.helper(node)
        if helper in SIZES:
            value = _finite(self.reader.literal(node.args[0]))
            if _is_number(value):
                return ["n", value, helper]
            text = ast.unparse(node.args[0])
            message = f"{name}(…) is for a plain number. {text} already has its unit, so leave {name} out"
            self.reader.wrong("UNIT_ROUND_A_RESULT", node, message)
            return go(node.args[0])
        function = self.reader.functions.get(name)
        if function is None or len(function.args.args) != len(node.args):
            return None
        scope = {argument.arg: go(value) for argument, value in zip(function.args.args, node.args, strict=True)}
        result = self.result(function, scope, depth)
        term = self.read(result, scope, depth + 1) if result else None
        return term if term and not _is_opaque(term) else None


def _is_opaque(term: Term) -> bool:
    return term[0] == "opaque" or any(_is_opaque(part) for part in term[1:] if isinstance(part, list))
