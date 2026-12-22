# @taucad/share-card

The picture and tags a chat app shows for a Tau link: one 1200x630 JPEG made from the project's own thumbnail, and the Open Graph and Twitter tags beside it.

- `@taucad/share-card` is pure: card URLs, file names, versions and `socialMeta`. It is safe in the UI's server bundle.
- `@taucad/share-card/render` draws the cards with sharp. Only `apps/ui/scripts/write-share-cards.mts` (at build time) and the API's card route import it.

Bump `shareCard.version` whenever the layout changes: it is part of every card's URL and cache key.
