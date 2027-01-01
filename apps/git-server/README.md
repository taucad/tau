# tau-git

Tau's Git server: it answers clones, fetches and pushes from repositories that live in an object-storage bucket. No
`git` program runs and nothing is unpacked to disk. It serves the same stored form as `tau-storage`
([`api-git-core`](../libs/api-git-core)), behind the same signed grant from `tau-api`, so both can serve one repository.

Git's bytes come from [`tau-git-engine`](../../libs/git-engine/core). What may happen is decided by
[`tau-git-rules`](../../libs/git-engine), generated from a proved model. The server only finds the facts, asks the rule
and does what it says.

## What happens

| Request      | Steps                                                                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fetch        | Walk commits from both ends, copy the compressed objects the client lacks. Reads the manifest first, unless it is set to answer from memory                                                 |
| Push         | Name and check every object it brings, ask the rules, store the pack, then replace the manifest if it is still the one the push started from. Two writes to the bucket, one after the other |
| After a push | List the files of the new version. If there are more than 8 packs, join the newest and delete what no manifest has needed for a while                                                       |

For a link, the server also gives a version's SHA-256 name (`version-name`), and sends one version or a folder of it by
that name (`version`) as the objects that prove it. It keeps the names in the bucket, in `names/sha256`, and can always
work them out again. Only what a branch or tag leads to is sent.

An artifact is a file or folder of one version that can be shown to people outside the project. It is part of the
manifest, so a deleted project ends its links with one write, and the copy in the mirror has it. `artifact-publish`,
`-share`, `-remove`, `-list`, `-open` and `-file` are for people who may read or change the project, which the grant
says. `artifact-visit` and `-visit-file` are for whoever has a link: they take its key, and always ask the bucket
whether it still is the key.

A push of up to 64 KB is durable with one write: its pack travels in the manifest, in the field `carried`. Its files are
written at the same time and nobody waits for them. The next manifest leaves the copy out once the file is known to be
stored. If the server dies in between, the next one that opens the repository writes the file. `tau-storage` takes such
a pack from the manifest too. The operation `settle` stores the files and leaves a manifest that carries nothing.

`node dist/git-servers-command.js` in `apps/api` compares this server with `tau-storage` on the same repositories. The
workflow `git-servers.yml` runs it on staging or production.

A push starts from the manifest in memory. If another server has replaced it, the bucket refuses the write, and the
push is decided again on the new one. A push that would be refused is always decided on what the bucket has.

A fetch reads the manifest first. With `TAU_GIT_FETCH_FROM_MEMORY=true`, as on staging and production, it is answered
from memory if `mayAnswerHeld` allows it: everything it names is there, and the API has recorded nothing newer. Versions do
not change, so the client gets all it asked for (`held_answer_is_whole`, [the rules](../../libs/git-engine/README.md)).
The one exception is a conflict's line that another server has just removed: until the API has recorded that, whoever may
read the project can still fetch it by its commit. Anything else, a refusal too, is decided on what the bucket has.

A client that does not know the newest version can ask for a branch by name, `want-ref refs/heads/<name>` in place of
`want <version>`. The answer then begins with the version and the name. This always reads the manifest.

What a machine holds in memory and on disk is a copy, which it can lose at any time.

## What a push may do

`tau-storage` decided this in a shell script inside Git, `pre-receive`. Each of its checks has a counterpart here.

| The script's refusal                                            | Decided by                                               | What the server finds out                                                             |
| --------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `GIT_PUSH_NOT_ADMITTED`                                         | The grant: without a valid one there is no answer at all |                                                                                       |
| `GIT_PUSH_REF_NOT_PUSHABLE`                                     | `admit_ref`: `pushable`                                  | The name is below a folder clients may write, and is no folder of another name        |
| `GIT_PUSH_REF_DELETION`                                         | `admit_ref`: `removes`                                   | The new value is empty                                                                |
| `GIT_PUSH_NOT_FAST_FORWARD`                                     | `admit_ref`: `expected`, `forward`                       | The branch is where the client says; its commit is behind the new one                 |
| `GIT_PUSH_RECORD_REWRITTEN`                                     | `admit_ref`: `log`, `grows`                              | Every event file of a log starts with its old content                                 |
| `GIT_PUSH_CONFLICT_REF_INVALID`                                 | `admit_ref`: `conflict_space`, `conflict_name`           | The name has a branch and a device                                                    |
| `GIT_PUSH_CONFLICT_OFF_LINE`                                    | `admit_ref`: `undecided`                                 | The branch's own line brings a commit with an open decision                           |
| `GIT_PUSH_VERSION_TAG_INVALID`, `…_MOVED`, `…_NUMBER_TAKEN`     | `admit_ref`: `numbered`, `number_free`                   | The tag's record, and whose number it is                                              |
| `GIT_PUSH_FILE_TOO_LARGE`, `GIT_PUSH_QUOTA`, `GIT_PUSH_CEILING` | `admit_size`                                             | The largest file, the pack's size, and what is left                                   |
| Git's own `receive.fsckObjects` and connectivity check          | `admit_ref`: `present`                                   | Every object is well formed, and all it refers to is in the push or in the repository |
| One refusal refuses the whole push                              | `admit_next`                                             |                                                                                       |

When to write and what an unclear answer means is `writer_step`, what to join is `join_pack`, and what may be deleted
is `may_delete`.

## Work on it

```sh
cargo clippy --all-targets -- -D warnings
scripts/check.sh    # against a bucket of its own, with stock Git, isomorphic-git and tau-api's contract
docker build --file apps/git-server/Dockerfile --target runtime .    # from the root of the repository
```

`src/config.rs` lists the environment variables. They have the names that `tau-storage` uses.
