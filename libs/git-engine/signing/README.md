# tau-git-signing

OpenPGP signatures on Git versions, and seals over a history that also hold against quantum computers. It makes and reads the bytes; it never sees a private key and has no cryptography of its own beyond hashing.

- **A version** carries an OpenPGP v4 signature, ECDSA on P-256. GnuPG, Git and GitHub read it.
- **A seal** is a commit without files on `refs/tau/seals/<device>`, signed with ML-DSA-65 and Ed25519 together ([RFC 9980](https://www.rfc-editor.org/rfc/rfc9980)). It names a version, and so all before it, by SHA-256.

`src/lib.rs` says how to use it. When a signature is good (`show_signature`) and when to seal (`seal_due`) is decided and proved in `../rules`.

| Task                                                                          | Command                             |
| ----------------------------------------------------------------------------- | ----------------------------------- |
| Prove the reading of packets                                                  | `cargo kani`                        |
| Ask GnuPG, Git and [rPGP](https://github.com/rpgp/rpgp) about real signatures | `cd interop && cargo run --release` |

The API checks new devices in `apps/api/app/api/signing-devices`, with the same fingerprints and the same statement.
