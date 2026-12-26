# 1. Accept both bare spec files and outcome-spec/v1 documents

## Status

Accepted, 26 Dec 2026, for version 2026.12.26.1. Recommended choice T762-1 (a)
of Capture request #762, agreed with its spec.

## Context

`verify` hashes a spec file and `diff` reads a copy from a repository. Spec
copies come in two shapes. Some repositories keep the bare specification object,
as this one does under `spec/requests/`. Others keep the whole outcome-spec/v1
document that Capture exports, where the spec sits under `specification` beside
the request, the agreement, the participants and the export time. The document's
other parts hold people's names and emails.

## Decision

Both shapes are accepted, with nothing to say which one a file is. A JSON object
with a `specification` or a `format` key is read as a document, and only its
`specification` part is used. Any other JSON object is read as a bare
specification. Either way `version` and `changeSummary` are left out, as Capture
leaves them out when it hashes, and the rest is hashed or compared.

## Consequences

- One method works on every copy in use today, with no setting to get wrong.
- Nothing outside `specification` is read into a record, so the names and emails
  in a document never reach swamp data. A test checks this.
- A document whose `specification` is missing or not an object is "unreadable
  (no specification)", rather than being hashed whole.
- A bare spec that happens to have a top-level `format` or `specification` field
  would be misread. Capture's spec content has neither field.
