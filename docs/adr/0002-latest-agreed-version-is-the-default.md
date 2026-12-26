# 2. The latest agreed version is the default

## Status

Accepted, 26 Dec 2026, for version 2026.12.26.1. Recommended choice T762-2 (a)
of Capture request #762, agreed with its spec.

## Context

A request can have several spec versions, and more than one of them can have
been agreed, for example after a revision. `verify` and `diff` check one version
per run. Most callers mean the version that is agreed now.

## Decision

Both methods take an optional `version`. Without it they use the highest version
that has an agreement in the Capture request record, whatever order the
agreements are listed in. With it they use that version.

When no version is agreed and none is named, `verify` uses the latest version
there is and answers "not agreed" with that version's hash. `diff` answers "not
agreed", since there is no agreed spec to compare with.

## Consequences

- `verify --input number=<n>` answers the question people ask most often with
  one input.
- An older agreement can still be checked by naming its version.
- A named version that the request doesn't have stops the run with the reason
  and stores nothing.
- Because a request with no agreement still gets its latest version's hash, a
  proposal can be checked with `verify` before it is agreed. That covers the
  check issue #3 asks for, but `run` still returns no items for a proposed spec,
  so issue #3 stays open.
