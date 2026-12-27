# 6. Where export writes, and how it fails

## Status

Accepted, 26 Dec 2026, for version 2026.12.26.2. The file layout is Capture
request #775's choice T775-3 (a), and the exportable statuses are named in its
scope. The other points are choices made while building #775, where its spec
doesn't say. The owner accepted the limit on other writers (see Consequences) as
Y577 (a).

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
  `specHash` and `agreedAt` only. `agreedAt` is copied exactly from Capture's
  agreement and must be an ISO-8601 date-time with a zone (`Z` or an offset). A
  request with no title, or with no such date, fails with the reason instead of
  getting an empty or made-up field.
- **Statuses (named by #775):** agreed, building and released. The status is
  checked first. Any other status answers "not agreed" and writes nothing, even
  when the named version doesn't exist. For an agreed, building or released
  request, a named version with no agreement also answers "not agreed", and a
  named version the request doesn't have fails, naming it.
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
- **One run per request at a time.** Before checking anything, the run makes
  `export.lock` in the request's folder with an exclusive create, and removes it
  when it finishes, whatever the outcome. A lock already there fails the
  request, naming it: it may belong to a running export or to one that was
  killed, and `export` can't tell which, so it never breaks it.
- **The two files are staged, then published.** Each missing file is written
  under a new temp name, created so it can't follow or replace anything, and
  must read back as written. Only when every staged file passes is each given
  its real name with a hard link, which fails rather than replace a file that
  appeared meanwhile. A filesystem without hard links fails the request with a
  reason saying so. Then the name is checked: its real path must be directly in
  the request's folder, and it must be the file this run created (same device
  and inode). If any step fails, the run takes back what it published and its
  temp files, but only names that still look like the files it wrote (same
  device and inode, checked just before each removal), and removes the empty
  folders it made. It never takes back a spec that a provenance record it didn't
  write, already at its name, points to by hash. The answer names anything it
  couldn't take back, and a written answer names any temp file it couldn't
  remove afterwards. A temp file whose inode can't be read right after it is
  created is removed at once, or named when that fails.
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
- Two exports of the same request into the same folder don't overlap: the second
  fails on the lock. Without the lock, a run that was rolling back could remove
  a spec that another run had just completed with its own provenance record. The
  lock only coordinates exports. It doesn't stop a person or another program
  changing the files meanwhile; the no-replace link and the checks after it
  still apply then.
- A killed run leaves `export.lock`, and every later export of that request
  fails until a person removes it. That is the price of never breaking a lock
  that might still be held.
- A run stopped after publishing the spec is completed by the next run with the
  request's title and agreed date as Capture holds them then.
- Folders on filesystems without hard links, such as some network or removable
  drives, can't be exported into.
- To replace an old copy, a person moves or deletes it first. `export` never
  replaces existing work, and with no other writer it never removes any.
- Deno offers no way to create or link a file relative to an opened folder, so a
  folder swapped for a link by another process at the wrong moment can still let
  one of this run's files appear outside for an instant. A file published
  outside is found by the check after linking and removed, unless the folder is
  swapped back first. A temp file created through a swapped folder can't be
  linked from the checked one, so the request fails. If the folder is swapped
  back before the run looks again, that temp file can be left where the link
  led, and the answer can't name it. Closing this fully needs folder-relative
  file calls.
- **Accepted limit: no other writer during a run.** The races left all need
  someone else to be writing to the export folder while a run is in progress.
  Another export counts, even of a different request, since the lock is per
  request. For example:
  - A folder swapped for a link from the temp file's creation until after its
    hard link, then swapped back before cleanup, leaves the temp file and the
    published copy outside the folder, with the spec's or its provenance
    record's text in them.
  - A folder swapped for a link and back between `makeInside`'s check of one
    folder and its making of the next leaves an empty folder outside, which
    `removeFolders` then misses. The same swap around the lock file's creation
    leaves an empty `export.lock` outside.
  - A file or folder swapped in between a check and its removal by name is
    removed: in cleanup after its inode check, in `removeFolders` after its
    check that the name is still a folder, and at `export.lock`, which is
    removed by name with no check.
  - A failed export that removes the empty `spec/requests` folder it made can
    make another export, which had just found that folder there, fail.

  `export` doesn't defend against another writer, and the owner has accepted
  this (Y577 a).
- An interrupted run can leave a `*.tmp` file next to the copy, never a
  half-written file under the real name.
- Files are written with the process's default permissions. `export` doesn't
  commit or push them.
