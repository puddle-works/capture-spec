# 6. Where export writes, and how it fails

## Status

Accepted, 26 Dec 2026, for version 2026.12.26.2. The file layout is Capture
request #775's choice T775-3 (a). The other points are choices made while
building #775, where its spec doesn't say.

## Context

Request #775 asks `export` to write each agreed spec and a provenance record
into a folder given by input, check that the written file reproduces the agreed
hash, and answer written, unchanged, not agreed or failed. It doesn't name the
provenance file, say which statuses count as agreed, or say how a write is made
safe or how one bad request affects the others.

## Decision

- **Layout (T775-3 a):** files go to
  `spec/requests/<request id>/outcome-spec.v<N>.json` under the folder, the
  layout built repositories already use when the folder is a repository's top
  folder. The provenance record sits next to it as
  `outcome-spec.v<N>.provenance.json`, with `requestId`, `title`, `version`,
  `specHash` and `agreedAt` only.
- **Exportable statuses** are agreed, building and released. Any other status,
  or a version with no agreement, answers "not agreed" and writes nothing.
- **A version** may be named only when exporting one request; with several, each
  request's latest agreed version is used.
- **Writes go through a temp file** in the same folder, created new. It is read
  back and hashed; only a matching file is renamed into place. A mismatch
  removes the temp file and any folder the run made, then answers "failed" with
  both hashes. When the same file is already there, nothing is replaced and the
  answer is "unchanged".
- **Writes stay inside the folder.** A request id must be a plain folder name
  (letters, digits, `.`, `_` and `-`, with no `..`). Each folder on the way is
  made one at a time and its real path is checked to be inside the given
  folder's real path before the next, so a link can't lead a write elsewhere.
- **One failing request doesn't stop the others.** Each request gets its own
  answer. A folder that doesn't exist, or isn't a folder, stops the whole run
  and stores nothing.

## Consequences

- An interrupted run leaves at most a `*.tmp` file, never a half-written copy
  under the real name.
- Running `export` twice is safe, and the second run says "unchanged".
- A builder can export several requests at once and see each one's answer,
  including the ones that failed.
- Files are written with the process's default permissions. `export` doesn't
  commit or push them.
