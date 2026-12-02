---
filesystem: patch
---

On OPFS, an append under a trust-table mark now notes the length the file held and the length it will hold before its bytes change (STO-25 E1a, P28). When a realm that died is recovered by its owner lock, an append that left the file shorter than its noted length is cut back to its prior length, and one that finished is kept, whatever its writer acknowledged. A file already shorter than its prior length, or one the engine cannot cut back, is flagged as possibly incomplete instead of being recorded silently. An append whose mark cannot take the note is written as a whole-file replace, so it leaves no torn tail. A later record now also removes an older mark whose notes name no staged copy.
