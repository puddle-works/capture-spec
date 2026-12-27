# 3. How verify and diff read, compare and fail

## Status

Accepted, 26 Dec 2026, for version 2026.12.26.1. These are choices made while
building Capture request #762, where its spec doesn't say. Amended 27 Dec 2026
(review R1): git never fetches a missing object. Amended again 27 Dec 2026
(review C1–C3): diff refuses a git older than 2.44, reads with `git cat-file`,
and words a missing path in a partial clone with care.

## Context

Request #762 asks for two read-only checks: recompute an agreed spec's SHA-256
and compare it with the stored hash, and list each field where a copy at a
commit differs from the agreed spec. The spec fixes the hash rule, the four
verdicts and the acceptance criteria. It leaves open where the live spec is read
from, how fields are matched, and which problems are verdicts and which are
failures.

## Decision

- **The live spec is Capture's `request` record.** Capture keeps every version
  under `specifications` and every agreement under `agreements` there, so a
  named version can be found. The `outcomeSpec` record that `run` reads holds
  only the latest export. `agreedBy` in that record is a name and email; in the
  request record it is a user ID. `verify` and `diff` copy neither.
- **The hash is Capture's own rule:** SHA-256 of the content as JSON with object
  keys sorted at every depth and no spaces, without `version` and
  `changeSummary`. Non-ASCII text is kept as it is, as `JSON.stringify` writes
  it.
- **Failures stop the run and store nothing.** They are an unknown request, a
  version the request doesn't have, a missing or unreadable file, a folder that
  isn't a git repository, an unknown commit, a path that isn't in the commit,
  and a path that names a folder or a submodule link rather than a file. Each error names what was missing.
- **Content that can't be used is a verdict.** A file or copy that isn't JSON,
  isn't an object, or holds no specification is answered "unreadable" with the
  reason. For text that isn't JSON the reason is always "not valid JSON": the
  parser's own message quotes part of the text, which could be a name.
- **The copy is read with `git cat-file blob <commit>:<path>`,** after
  `git rev-parse --verify --quiet <commit>^{commit}` tells an unknown commit
  from a missing path. Only full 40- or 64-character lowercase commit IDs are
  accepted, so a branch name or short ID can't silently point somewhere else.
  git runs only in the given repository and reads only. It runs with only PATH
  and HOME from the caller's environment, so no GIT_DIR or GIT_WORK_TREE from
  the caller can point it elsewhere. The folder given must be the repository's
  own top folder (or a bare repository's own folder): git's
  `rev-parse --show-toplevel` (or `--absolute-git-dir`) must name that same real
  path, so a plain folder inside a repository is refused. This replaced an
  earlier GIT_CEILING_DIRECTORIES guard, which splits on ":" and so let a plain
  folder through when a folder name above it held a colon. `cat-file` runs no
  log, diff or signature code (review C3): `git show` did, so a path naming a
  gitlink to a signed commit let a repository that sets `log.showSignature`
  and `gpg.program` run that program. A path naming a folder or a submodule
  link is refused as "not a file", which `git ls-tree` tells apart from a
  file the repository doesn't store.
- **git never fetches a missing object** (review R1). In a partial clone, such
  as one made with `--filter=blob:none`, git would otherwise fetch the
  file from the clone's remote: that writes new objects into the repository,
  reaches the network with the caller's own git settings, and can run a command
  the repository's config names. git runs with `GIT_NO_LAZY_FETCH=1`, so a file
  the repository doesn't hold stops the run with "not stored in", and nothing
  is written.
- **diff refuses a git older than 2.44** (review C1). Only git 2.44 and newer
  honour `GIT_NO_LAZY_FETCH`, so before any other git call diff runs
  `git version` and stops with "diff needs git 2.44 or newer" below that, or
  when it can't read the version. Suffixes such as `.windows.1` and
  `(Apple Git-154)` are allowed.
- **A missing path in a partial clone is worded with care** (review C2). git
  says "does not exist in" both for a path the commit lacks and, in a clone
  made with `--filter=tree:0`, for one whose folder the clone doesn't hold. When
  the repository's own config marks it as a partial clone
  (`extensions.partialClone` or a `remote.<name>.promisor`), the error says the
  path "is not in commit …, or this partial clone doesn't hold it". git's
  "exists on disk, but not in" (a file committed later) also means the path is
  not in the commit.
- **Fields are matched by key in objects and by position in lists.** A value
  whose type differs is listed at its own path. Paths read like
  `acceptanceCriteria[1].text` and `scope.in[5]`. Each value is stored as its
  JSON text, and a field one side lacks is stored as absent.
- **`run` is unchanged.** Its arguments, its result and its recipe workflow stay
  as they were. No workflow is added for the new methods: they are run as
  behavior methods.

## Consequences

- The tests need `--allow-run=git` plus the path of the stub git in
  `extensions/models/testdata/stub-git/`. The Makefile, CI and README say so.
- diff refuses git older than 2.44, such as the 2.39 that Debian 12 and Apple
  ship. A test with a stub git checks that 2.43.0 is refused before any other
  git call and that 2.44.0 is accepted; another diffs a real blobless clone and
  fails if anything is written.
- A copy in a partial clone that lacks the file can't be compared until the
  person fetches it themselves, for example with `git fetch` or by checking the
  commit out.
- An item inserted in the middle of a list shows that position and every later
  one as different. Matching list items by content would hide reorderings, which
  also change the hash, so position is the honest answer.
- A failed run leaves the previous result in place, so a stale answer is never
  overwritten by a half answer.
- Records hold hashes, versions, the request's status, paths, field paths and
  spec text. No person's name or email reaches them.
