---
brep-lift-core: patch
---

A corner that the program finds step by step is held to 4e-11 mm of its faces, where it was 1e-6 mm, and one more step is taken towards it. Near the end of a parameter's reach such a corner could be off by more than the check at release allows, and the parameter was then marked as wrong; such a drag now goes to the kernel. The programs of models with such corners grow by 4 to 11 %.
