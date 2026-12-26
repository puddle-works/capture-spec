# 5. Flag personal details in the spec, never remove them

## Status

Accepted, 26 Dec 2026, for version 2026.12.26.2. Capture request #775 agreed
this as choice T775-2 (a).

## Context

`export` leaves out everything about the people on a request. A spec's own text
can still hold an email address or a home-folder path. Removing them would
change the content, and then the copy would no longer reproduce its agreed hash.
Hand edits like that are what broke copies before.

## Decision

- The spec is written exactly as Capture keeps it, and never edited.
- Its text is scanned for email addresses and for home-folder paths
  (`/Users/<name>`, `/home/<name>` and `C:\Users\<name>`). Each string is
  checked at its field path, such as `scope.in[2]`, and the answer names the
  field and the kind, "email" or "home path".
- The answer never repeats what was found, so the detail doesn't spread into
  records or logs.
- A finding doesn't stop the export: the file is still written, and the outcome
  owner revises the spec in Capture and agrees it again.

## Consequences

- Every exported copy reproduces its agreed hash.
- A spec that holds a personal detail is still copied with it until someone
  revises it. The answer says where to look.
- The scan is a pattern match. It can miss a detail written in an unusual form,
  and it can flag a string that only looks like one, such as an example address.
