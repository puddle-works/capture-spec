# Look up and verify Capture outcome specs

Answer a Capture request number with its agreed specification version and hash, who agreed it and when, and whether each configured copy of the spec still matches. Check a spec's hash again from Capture or a file (`verify`), list the fields a repository's copy at a commit changes (`diff`), and write agreed specs into a repository for a builder, without anyone's name or email (`export`).

## For the user

Your builder will give you a one-line command to run it. It asks for the values below.

| What to enter | Kind | Default |
|---|---|---|
| The Capture request number to check. | integer | required |

**You get:** The agreed spec version and hash, who agreed it and when, and one line per configured folder: the copy matches, differs (naming its version) or is missing.

### Check that a spec is still the agreed one

`run` trusts the hash Capture stored when the spec was agreed. Two more
methods check the content itself, so nobody has to recompute a hash with
`jq` and `shasum` or compare two copies by eye. Both only read: they change
no Capture request, no file and no repository.

**`verify`** works out the spec's SHA-256 again, the way Capture does when
it stores an agreement: the spec as JSON with its keys sorted at every level
and no spaces, leaving out `version` and `changeSummary`. Then it compares
that with the agreed hash. It answers one of four verdicts:

- **match**, with the hash;
- **mismatch**, naming the agreed hash and the one it worked out;
- **not agreed**, with the request's status and the hash of its latest
  version, so you can check a proposal before you agree it;
- **unreadable**, with the reason, when a file isn't JSON or holds no spec.

Give it the request number. It checks the latest agreed version unless you
name another with `version`. Add `file` to hash a file instead of the
Capture record. The file can be a bare specification or a whole
outcome-spec/v1 document, of which only the `specification` part counts.

Worked example, with the copy of this version's own spec (request #762)
that this repository keeps:

```bash
swamp behavior run capture-spec-model verify --input number=762 \
  --input file=spec/requests/e7b9a059-a00b-473f-97d4-1becb54b76cd/outcome-spec.v1.json
```

```text
#762 version 1: match, hash b093b76616e53070e03d7abe13c382afd32a314b0f6ec0a56bfa07f4cdd155b8 (recomputed from spec/requests/e7b9a059-a00b-473f-97d4-1becb54b76cd/outcome-spec.v1.json).
```

Had someone edited the file, the line would read `#762 version 1:
mismatch, agreed hash b093…55b8, recomputed hash …` with the new hash.

**`diff`** reads a copy of the spec from a git repository at a full commit
ID, with `git show`, and lists each field that differs from the agreed spec,
with both values. Say a repository's copy at commit `4f1c…` (all 40
characters) changed the text of the second acceptance criterion and added a
sixth scope item:

```bash
swamp behavior run capture-spec-model diff --input number=762 \
  --input repo=/path/to/repo --input commit=<full commit ID> \
  --input path=spec/outcome-spec.json
```

```text
acceptanceCriteria[1].text: agreed "For a stand-in whose stored hash differs from its content, the verdict is mismatch, naming both hashes", copy "A changed criterion.".
scope.in[5]: agreed absent, copy "An added scope item.".
```

An identical copy answers `<commit>:<path>: no differences from #762 version
1.` Fields are compared by name in objects and by position in lists, so an
item inserted in the middle of a list shows every later item as changed.

`verify` and `diff` stop with the reason, and store nothing, when the
request, the version, the file, the commit or the path doesn't exist, or
when `repo` is a plain folder inside a repository rather than the
repository itself. What
they store holds hashes, field paths and spec text only: never the names or
emails of the people on a request or an outcome-spec document.

The decisions behind this are in [docs/adr](docs/adr/).

### Export agreed specs for a builder

A builder commits a copy of the agreed spec next to the code it builds.
Capture's own export also carries the names and emails of the people on the
request, so copies used to be cut out by hand, and hand edits broke their
hashes. `export` writes the copy for you, exactly as it was agreed.

Give it one or more request numbers and the folder to write into, usually a
repository's top folder. Each request must be agreed, building or released.
It exports the latest agreed version unless you name another with `version`,
which you can do only when you export one request. For each request it
writes two files into `spec/requests/<request id>/` under the folder:

- `outcome-spec.v<N>.json`, the specification exactly as agreed, with
  nothing added or removed;
- `outcome-spec.v<N>.provenance.json`, a small record of the request id,
  title, version, hash and the date it was agreed. It holds no names or
  emails.

Before either file gets its name, `export` checks that the spec it is about
to write, exactly as it will be in the file, hashes to the agreed hash: keys
sorted at every level, no spaces, and no field left out. If it doesn't, the
request fails, naming both hashes, and nothing is written or replaced. It
answers one line per request:

- **written**, with the file's path and hash, and the name of any temp file
  it couldn't remove afterwards;
- **unchanged**, when both files were already there, the same;
- **not agreed**, with the request's status, and nothing written;
- **failed**, with the reason.

It never replaces a file. If a different file, or something that isn't a
plain file, is already at either name, the request fails, that file is kept
as it is, and nothing is written. Move or delete it yourself if the agreed
copy should take its place. The two files are written together: if the
second can't be written, the first is taken back, unless a provenance
record someone else put there meanwhile names that same spec. If a run is
stopped between the two, the next run finds the spec already there and adds
the missing provenance record, from the request as Capture holds it then.

Only one export of a request runs at a time. While it works, it keeps a lock
file, `export.lock`, in the request's folder, and removes it when it
finishes. A second run that finds the lock fails, naming it, and writes
nothing. A run that is killed can leave the lock behind; `export` never
breaks it. Once you are sure no export is running, delete the lock and run
again. The lock works between runs that write into the same folder; it
can't stop someone editing the files by hand at the same moment.

`export` needs a folder on a filesystem with hard links: it gives each file
its name with a hard link, which never replaces what is there. On a
filesystem without them, such as some network or USB drives, the request
fails with a reason saying so, and nothing is written.

One request failing doesn't stop the others. If the folder itself doesn't
exist, the run stops and stores nothing.

`export` never changes the spec's text, because that would break its hash.
If the text holds an email address or a home-folder path such as
`/Users/<name>/`, the line names each field where it found one, for example
`scope.in[2] (email)`, without repeating what it found. A field whose own
name isn't a plain word is shown by its position instead, such as
`notes{0}`, so its name isn't repeated either. Revise the spec in Capture
and agree it again, then export the new version.

The request's title goes into the provenance record, so it is checked
more strictly. A title holding an email address, a home-folder path, or the
name or email of one of the request's own participants (in any capitals)
fails the request, without repeating it, and nothing is written. So does a
request with no title, or an agreed date that isn't an ISO-8601 date-time
such as `2026-12-26T18:01:02.511Z`; the date is copied exactly as Capture
holds it. In the spec itself only emails and home-folder paths are
recognised. A person's name written as plain words isn't, so keep names out
of specs.

It writes only inside the folder you give. It refuses a request id that isn't a
plain folder name, and a folder on the way that is a link leading outside. Each
file is checked again after it is written, and taken back if a folder was
swapped for a link meanwhile, unless it was swapped back first. It doesn't
commit or push anything.

These promises hold as long as nothing else writes to the export folder while a
run is in progress, and that includes another export, even of a different
request. If another program swaps a folder or file there at just the wrong
moment, a temp file, a copy of the spec or its provenance record, an empty
folder or an empty lock file can be left outside the folder, cleaning up can
remove something that program had just put in place, or the other export can
fail. `export` doesn't defend against that, and the owner has accepted this
limit: don't let anything else write to the folder during an export.

Worked example, exporting request #775 into a repository:

```bash
swamp behavior run capture-spec-model export --input 'numbers:json=[775]' \
  --input folder=/path/to/repo
```

```text
#775 version 1 written at /path/to/repo/spec/requests/72f8089c-a97c-4597-b5f3-0e9c43422e06/outcome-spec.v1.json, hash f02d9154e54b6e8255d4844081cc18dee2439c72d7a1deffcdda9da2d77598e5.
```

Run it again and the line says `unchanged` instead of `written`. The
provenance record next to it reads:

```json
{
  "requestId": "72f8089c-a97c-4597-b5f3-0e9c43422e06",
  "title": "Export agreed specs without personal details",
  "version": 1,
  "specHash": "f02d9154e54b6e8255d4844081cc18dee2439c72d7a1deffcdda9da2d77598e5",
  "agreedAt": "2026-12-26T18:01:02.511Z"
}
```

## For the builder

First draft generated by puddleworks-factory from the app spec `capture-spec`.
See [CLAUDE.md](CLAUDE.md) for the bounded purpose and what is out of scope.

Spec: [where it was agreed](http://127.0.0.1:3002/requests/64c9ac1c-9794-415b-a110-679c27fc6d07), version 1, hash `49df04c969fd264fdf05d97431893e1b0ce1f77f2102bf2b2a2b3fabd1762185`.

`verify` and `diff` come from request #762
(`e7b9a059-a00b-473f-97d4-1becb54b76cd`), version 1, hash
`b093b76616e53070e03d7abe13c382afd32a314b0f6ec0a56bfa07f4cdd155b8`. Its spec
is kept as agreed in
`spec/requests/e7b9a059-a00b-473f-97d4-1becb54b76cd/outcome-spec.v1.json`.

`export` comes from request #775
(`72f8089c-a97c-4597-b5f3-0e9c43422e06`), version 1, hash
`f02d9154e54b6e8255d4844081cc18dee2439c72d7a1deffcdda9da2d77598e5`. Its spec
is kept as agreed in
`spec/requests/72f8089c-a97c-4597-b5f3-0e9c43422e06/outcome-spec.v1.json`.

- Extension: `@puddleworks/capture-spec` in `extensions/models/capture_spec.ts`
- Entry point: workflow `@puddleworks/capture-spec` in
  `workflows/workflow-capture-spec.yaml`
- Delivery method: `packaged_script`

Create the model instance the workflow runs:

```bash
swamp model create @puddleworks/capture-spec capture-spec-model \
  --global-arg specDirs=<specDirs>
```

Run it:

```bash
swamp workflow run @puddleworks/capture-spec --input number=<number>
```

Test it:

```bash
DENO=$(swamp doctor extensions --json | jq -r '.denoPath')
$DENO check extensions/models/capture_spec.ts
$DENO test --allow-read --allow-write --allow-env --allow-run=git extensions/models/
```

The tests need `--allow-run=git` because `diff` reads copies with git; the
tests make their own throwaway repositories and use no network.

CI (`.github/workflows/ci.yml`) runs the tests and a publish dry run. The
dry run needs two repository secrets, `SWAMP_API_KEY` and
`SWAMP_SIGNIN_TOKEN`: `swamp auth token create` prints both.
