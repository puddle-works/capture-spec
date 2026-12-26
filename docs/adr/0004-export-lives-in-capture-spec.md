# 4. Export lives in capture-spec

## Status

Accepted, 26 Dec 2026, for version 2026.12.26.2. Capture request #775 agreed
this as choice T775-1 (a).

## Context

Builders commit a copy of each request's agreed spec. Capture's outcome-spec
export also carries the participants' names and emails and the agreer's details,
so agents cut the specification out by hand and check its hash with their own
scripts. Hand edits have broken copies. The export could live in a new package,
in Capture itself, or in capture-spec, which already reads agreed specs and
checks their copies.

## Decision

Add an `export` method to `@puddleworks/capture-spec`. It reads the same live
`request` record that `verify` and `diff` read, and hashes with the same
canonical rule, so all three methods agree on what the agreed spec is. Capture
is not changed.

## Consequences

- One package reads, checks and writes spec copies, and a copy that `export`
  writes passes `verify` and shows no differences in `diff`.
- capture-spec now writes files, which it didn't before. Its write is limited to
  the folder given (see ADR 0006), and its tests already need `--allow-write`.
- The model goes to 2026.12.26.2 with an upgrade step that keeps every setting.
