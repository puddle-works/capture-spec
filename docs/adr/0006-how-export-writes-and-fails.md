# 6. Where export writes, and how it fails

## Status

Accepted, 26 Dec 2026, for version 2026.12.26.2. The file layout is Capture
request #775's choice T775-3 (a), and the exportable statuses are named in its
scope. The other points are choices made while building #775, where its spec
doesn't say.

## Context

Request #775 asks `export` to write each agreed, building or released request's
spec and a provenance record into a folder given by input, check that the
written file reproduces the agreed hash, write only inside that folder, and
answer written, unchanged, not agreed or failed. It doesn't name the provenance
file, or say how the two files are written safely, what happens to a file
already there, or how one bad request affects the others.

## Decision

- **Layout (T775-3 a):** files go to
  `spec/requests/<request id>/outcome-spec.v<N>.json` under the folder, the
  layout built repositories already use when the folder is a repository's top
  folder. The provenance record sits next to it as
  `outcome-spec.v<N>.provenance.json`, with `requestId`, `title`, `version`,
  `specHash` and `agreedAt` only. A request with no title or no agreed date
  fails with the reason instead of getting an empty field.
- **Statuses (named by #775):** agreed, building and released. The status is
  checked first. Any other status, or a version with no agreement, answers "not
  agreed" and writes nothing, even when the named version doesn't exist.
- **A version** may be named only when exporting one request; with several, each
  request's latest agreed version is used.
- **The hash is of the exact object written:** keys sorted at every depth,
  compact JSON, with no field left out and no part of it read as an outcome-spec
  document. Capture's own rule leaves out a top-level `version` and
  `changeSummary`. A spec holding either would match Capture's hash but not a
  plain hash of its file, so it fails, naming both hashes, before anything is
  written.
- **Nothing already there is replaced.** Each name is checked without following
  links. A different file, or anything that isn't a plain file, fails the
  request and is kept as it is. When both files are already the same, the answer
  is "unchanged".
- **The two files are staged, then published.** Each missing file is written
  under a new temp name, created so it can't follow or replace anything, and
  must read back as written. Only when every staged file passes is each given
  its real name with a hard link, which fails rather than replace a file that
  appeared meanwhile. Then the name is checked: its real path must be directly
  in the request's folder, and it must be the file this run created (same device
  and inode). If any step fails, the run takes back what it published and its
  temp files, but only names that are still the files it wrote, and removes the
  empty folders it made. The answer names anything it couldn't take back.
- **Writes stay inside the folder.** A request id must be a plain folder name
  (letters, digits, `.`, `_` and `-`, with no `..`). Each folder on the way is
  made one at a time and its real path is checked to be inside the given
  folder's real path before the next.
- **One failing request doesn't stop the others.** Each request gets its own
  answer. A folder that doesn't exist, or isn't a folder, stops the whole run
  and stores nothing.

## Consequences

- Two files can't be renamed into place in one step. If a run is stopped between
  publishing the spec and its provenance record, the spec is left alone. The
  next run finds it the same and adds the record, so rerunning completes the
  pair.
- Two runs at the same time can't overwrite each other. The run that publishes a
  name first wins. The other finds a different file there, fails and takes back
  its own files, so the pair left always comes from one snapshot.
- To replace an old copy, a person moves or deletes it first. `export` never
  discards existing work.
- Deno offers no way to create or link a file relative to an opened folder, so a
  folder swapped for a link by another process at the wrong moment can still let
  one of this run's files appear outside for an instant. A file published
  outside is found by the check after linking and removed. A temp file created
  through a swapped folder can't be linked from the checked one, so the request
  fails. If the folder is swapped back before the run looks again, that temp
  file can be left where the link led, and the answer can't name it. Closing
  this fully needs folder-relative file calls.
- An interrupted run can leave a `*.tmp` file next to the copy, never a
  half-written file under the real name.
- Files are written with the process's default permissions. `export` doesn't
  commit or push them.
