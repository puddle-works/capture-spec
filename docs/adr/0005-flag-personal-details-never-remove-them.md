# 5. Flag personal details in the spec, never remove them

## Status

Accepted, 26 Dec 2026, for version 2026.12.26.2. Capture request #775 agreed
this as choice T775-2 (a). How field names and the title are handled are choices
made while building #775, where its spec doesn't say.

## Context

`export` leaves out everything about the people on a request. A spec's own text
can still hold an email address or a home-folder path. Removing them would
change the content, and then the copy would no longer reproduce its agreed hash.
Hand edits like that are what broke copies before. The request's title is copied
into the provenance record, which #775 says holds no names or emails.

## Decision

- The spec is written exactly as Capture keeps it, and never edited.
- Its text is scanned for email addresses and for home-folder paths
  (`/Users/<name>`, `/home/<name>` and `C:\Users\<name>`). Each string is
  checked at its field path, such as `scope.in[2]`, and the answer names the
  field and the kind, "email" or "home path".
- Field names are scanned as well. A field name that isn't a plain word
  (letters, digits, `_` and `$`, not starting with a digit) is shown in a field
  path by its position in its object, as `{N}`, so a name holding a detail is
  never repeated. A plain word can't hold an email address or a path.
- The answer never repeats what was found, so the detail doesn't spread into
  records or logs.
- A finding in the spec doesn't stop the export: the file is still written, and
  the outcome owner revises the spec in Capture and agrees it again.
- The title is scanned the same way, and also checked for the names and emails
  of the request's own participants, as Capture's request record lists them,
  ignoring capitals and spacing. A finding there fails the request, without
  repeating it, and nothing is written. Leaving the title out or editing it
  would make the provenance record say something Capture doesn't, so the title
  is revised in Capture instead.

## Consequences

- Every exported copy reproduces its agreed hash.
- A spec that holds a personal detail is still copied with it until someone
  revises it. The answer says where to look.
- In the title, the request's own participants are recognised by name. Anyone
  else's name, and any name in the spec or a field name, is not: only email
  addresses and home-folder paths are recognised there, and no pattern could
  tell a name from other words. This is not a guarantee that no name is ever
  copied into the spec copy.
- The scan is a pattern match. It can miss an address or path written in an
  unusual form, and it can flag a string that only looks like one, such as an
  example address.
