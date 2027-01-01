# The image of Tau's Git server. Built from the root of the repository, because it takes in `libs/git-engine`:
#
#   docker build --file apps/git-server/Dockerfile --target runtime .

FROM rust:1.100.1-slim-bookworm AS build
WORKDIR /tau
COPY libs/git-engine/core libs/git-engine/core
COPY libs/git-engine/rules libs/git-engine/rules
COPY libs/git-engine/specs/lean/corpus/rules.expected libs/git-engine/specs/lean/corpus/rules.expected
COPY apps/git-server/Cargo.toml apps/git-server/Cargo.lock apps/git-server/
COPY apps/git-server/src apps/git-server/src
RUN cargo build --release --locked --manifest-path apps/git-server/Cargo.toml

# No shell, no package manager and no `git`: the server is the one program in it.
FROM gcr.io/distroless/cc-debian12:nonroot AS runtime
COPY --from=build /tau/apps/git-server/target/release/tau-git /usr/local/bin/tau-git
EXPOSE 3100 9464
ENTRYPOINT ["/usr/local/bin/tau-git"]
