# Decisions: links to a version of a project

The form of a link, `/s/git~github-<repository>.<commit>[.<folder>]`, is Tau's own and the same on the web. These are about the app.

## The app reads the version from github.com itself, and checks every byte against the link

Nothing passes through Tau. The link holds the hash of the version, the version names its folders by hash and they name the files, so `core/src/version.rs` uses only what somebody it already trusts has named. A server can answer with nothing, but not with something else. The hash is Git's SHA-1, computed in the form that finds a prepared collision.

Reading Git's packs is `tau-git-engine`, which the server uses too. It is the only Rust code outside this folder, and brings `sha1`, `sha1-checked`, `flate2` and `crc32fast`.

## A link opens a copy, as an example does

What the person changes is theirs, and the link goes on naming what it named. What stood on the screen stays until the copy is ready, and an assistant at work there goes on.

## What cannot be opened whole is not opened at all

Files that only point elsewhere, parts that are other repositories, files kept outside Git, names that could leave the project's folder or that some devices would mix up, and more than 200 files or 800 folders. The rules are `core/src/protocol/link.rs`, proved with Kani. The app says which file it was.

## Links open in the app through the system's universal links

Tau's sites name the app in `/.well-known/apple-app-site-association`, for the addresses of versions only. Everything else, and every phone without the app, stays in the browser.
