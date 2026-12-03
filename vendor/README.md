# Development packages

`@neon/durable-streams` is not on npm yet. These are unchanged `pnpm pack` outputs
from the public [`neondatabase/neon-pkgs`](https://github.com/neondatabase/neon-pkgs)
checkout at the commit in [provenance.json](provenance.json), including the matching
Realtime package. They make this demo installable without a sibling checkout or
publishing an experimental library. Each archive includes its package's license.

The root pnpm override ensures transitive Realtime imports use the recorded build.
Replace the file dependency and override with qualified published versions when
the library is released. Regenerate and review the checksums when updating either
archive; do not silently replace an archive under the same filename.
