---
host: patch
---

On a project with no main entry, the first `evaluate_model` or `test_model` call the model wrote in a response is now the one whose file becomes main, whichever finishes first, and a `read_file` of `tau.json` written after it sees the adopted entry. While the project may still be entry-less a verdict runs in call order against other verdicts and project-wide reads; once an entry is known, verdicts, captures and reads overlap as before.
