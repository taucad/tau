# Decisions: Git

The program's own decisions about Git, `GD1` and on, are in its charter in the Brain. These are the ones about the app.

## GitHub is connected through Tau's GitHub App, in the browser sheet that also signs in

Tau keeps the connection, so the app holds no lasting GitHub token, and the person chooses on GitHub which repositories Tau may see. The page comes back to `com.taucad.revzero:/github` with a proof that only this phone gets. Tau completes the connection only with it, so an address that somebody else started and passed on connects nothing of the person's to them.

## The page is behind the feature flag GitHub until a repository can be opened

Until then it shows the repositories and what may be done to each, and says that none can be opened. Archived repositories, and those the person may only read, can be opened but not changed.
