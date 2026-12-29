# Decisions: links to a version of a project

The form of a link is Tau's own and the same on the web: `/s/git~github-<repository>.<commit>[.<folder>]` for GitHub, and `/s/git~tau-<project>.<name>[.<folder>]` for a project in Tau Cloud, where the name is the SHA-256 one that Git defines for the same version. These are about the app.

## The app reads the version from github.com itself, and checks every byte against the link

Nothing passes through Tau. The link holds the hash of the version, the version names its folders by hash and they name the files, so `core/src/version.rs` uses only what somebody it already trusts has named. A server can answer with nothing, but not with something else. The hash is Git's SHA-1, computed in the form that finds a prepared collision.

Reading Git's packs is `tau-git-engine`, which the server uses too. It is the only Rust code outside this folder, and brings `sha1`, `sha1-checked`, `flate2` and `crc32fast`.

## A link opens a copy, as an example does

What the person changes is theirs, and the link goes on naming what it named. What stood on the screen stays until the copy is ready, and an assistant at work there goes on.

## What cannot be opened whole is not opened at all

Files that only point elsewhere, parts that are other repositories, files kept outside Git, names that could leave the project's folder or that some devices would mix up, and more than 200 files or 800 folders. The rules are `core/src/protocol/link.rs`, proved with Kani. The app says which file it was.

## Links open in the app through the system's universal links

Tau's sites name the app in `/.well-known/apple-app-site-association`, for the addresses of versions only. Everything else, and every phone without the app, stays in the browser.

## A project kept in Tau is read as a whole, and by the same walk (D280)

Tau answers with all objects of the version at once, under SHA-256 names, and only to somebody who may read the project: the link is an address and no permission. `VersionReader.whole` hashes each object and gives it a number for its name. The walk from the version to its files, with every rule above, is then the one for GitHub. `core/examples/link.rs` sends a project to Tau's own server, opens its link and changes every byte of the answer in turn; each is refused.

## The phone names the version itself (D281)

A link can be shared once Tau Cloud has everything that was changed. The project's settings send what is left first and then show the button; until then they say why there is none. The name is worked out from the project's own history on the phone, as for a seal, so no server is trusted with what the link says. It is the name that the server gives the version too.
