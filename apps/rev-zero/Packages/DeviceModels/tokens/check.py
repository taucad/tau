"""Known answers for a tokenizer, from the reference implementation: python check.py <tokenizer.json> <tokens.check.json>

Needs `pip install tokenizers==0.23.3`. The texts are in lines.jsonl, one JSON string a line. `tell check` and the app
compare their own tokenizer with these.
"""

import hashlib
import json
import pathlib
import sys

from tokenizers import Tokenizer

source, target = map(pathlib.Path, sys.argv[1:])
data = source.read_bytes()
tokenizer = Tokenizer.from_str(data.decode())
lines = (pathlib.Path(__file__).parent / "lines.jsonl").read_text(encoding="utf-8").split("\n")
texts = [json.loads(line) for line in lines if line]
answer = {
    "tokenizer": hashlib.sha256(data).hexdigest(),
    "lines": [{"text": text, "tokens": tokenizer.encode(text, add_special_tokens=False).ids} for text in texts],
}
target.write_text(json.dumps(answer, separators=(",", ":")) + "\n", encoding="ascii")
print(len(texts), "lines,", sum(len(line["tokens"]) for line in answer["lines"]), "tokens")
