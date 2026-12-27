/**
 * Tests for the verify and diff methods of @puddleworks/capture-spec
 * (Capture request #762). They run the real behaviour against a fake
 * Capture `request` record, temp files and a throwaway git repository.
 *
 * Run with: make test
 *
 * @module
 */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "jsr:@std/assert@1.0.19";
import { assertSpyCallArgs, stub } from "jsr:@std/testing@1.0.21/mock";
import {
  behaviour,
  DiffArgsSchema,
  DiffResultSchema,
  model,
  VerifyArgsSchema,
  VerifyResultSchema,
} from "./capture_spec.ts";

const HERE = new URL("./", import.meta.url);
const DOC_140 = JSON.parse(
  await Deno.readTextFile(new URL("testdata/spec140.json", HERE)),
);
const ID = "377b1276-cf00-4f5f-a59f-99a588961f57";
/** The agreed hash of #140 version 3, as Capture stored it. */
const HASH_V3 =
  "74a0dda1ea09aa5a00e58862f53f27d17f7171119058eea8984dd952c8f9933b";
const SETTINGS = { specDirs: "example" };

/** Version 3's content as Capture keeps it: no version, no changeSummary. */
function contentV3(): Record<string, unknown> {
  const { version: _v, changeSummary: _c, ...content } = structuredClone(
    DOC_140.specification,
  );
  return content;
}

/** The SHA-256, worked out here with the shell-free rule the spec states. */
async function sha256(text: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(o).sort().map((k) => [k, sorted(o[k])]),
    );
  }
  return value;
}

const hashOf = (content: unknown) => sha256(JSON.stringify(sorted(content)));

/** Version 2 is older and different: it was proposed, then replaced. */
function contentV2(): Record<string, unknown> {
  const content = contentV3();
  content.desiredOutcome = "An earlier outcome.";
  return content;
}

type Overrides = {
  status?: string;
  agreements?: unknown[];
  specifications?: unknown[];
};

/** A Capture `request` record shaped as Capture's store writes it. */
function requestRecord(o: Overrides = {}) {
  return {
    name: `request-${ID}`,
    attributes: {
      id: ID,
      number: 140,
      title: "Install a pinned CLI with verification",
      status: o.status ?? "building",
      outcomeOwnerId: "user-owner",
      participants: [{
        userId: "user-owner",
        role: "outcome_owner",
        name: "Pat Example",
        email: "pat@example.com",
      }],
      specifications: o.specifications ?? [
        { version: 2, status: "superseded", content: contentV2() },
        {
          version: 3,
          status: "agreed",
          content: contentV3(),
          changeSummary: "Why version 3 changed.",
        },
      ],
      agreements: o.agreements ?? [
        {
          specVersion: 3,
          agreedBy: "user-owner",
          agreedAt: "2026-11-29T20:40:57.330Z",
          specHash: HASH_V3,
        },
      ],
    },
  };
}

function useCapture(records: unknown[]) {
  const calls: Array<[string, string | undefined]> = [];
  behaviour.useReader((modelName, specName) => {
    calls.push([modelName, specName]);
    return Promise.resolve(
      specName === "request"
        ? records as Array<{ name: string; attributes: unknown }>
        : [],
    );
  });
  return calls;
}

async function withTempDir(fn: (dir: string) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "capture-spec-762-" });
  try {
    await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** A fake model context that records every resource write. */
function context() {
  const writes: Array<{ specName: string; data: Record<string, unknown> }> = [];
  return {
    writes,
    ctx: {
      globalArgs: SETTINGS,
      readModelData: (modelName: string, specName?: string) =>
        Promise.resolve(
          modelName === "capture" && specName === "request"
            ? [requestRecord()]
            : [],
        ),
      writeResource: (
        specName: string,
        name: string,
        data: Record<string, unknown>,
      ) => {
        writes.push({ specName, data });
        return Promise.resolve({ name });
      },
    },
  };
}

// --- Throwaway git repository -------------------------------------------

async function git(dir: string, ...args: string[]): Promise<string> {
  const out = await new Deno.Command("git", {
    args,
    cwd: dir,
    clearEnv: true,
    env: {
      PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin",
      HOME: dir,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!out.success) {
    throw new Error(new TextDecoder().decode(out.stderr));
  }
  return new TextDecoder().decode(out.stdout).trim();
}

/** A repo with one commit holding `path`, and that commit's full ID. */
async function repoWith(
  dir: string,
  path: string,
  text: string,
): Promise<string> {
  await git(dir, "init", "-q", "--template=", ".");
  const full = `${dir}/${path}`;
  await Deno.mkdir(full.slice(0, full.lastIndexOf("/")), { recursive: true });
  await Deno.writeTextFile(full, text);
  await git(dir, "add", "--", path);
  await git(dir, "commit", "-q", "--no-verify", "-m", "copy");
  return await git(dir, "rev-parse", "HEAD");
}

// --- Inputs ---------------------------------------------------------------

Deno.test("verify takes a number and an optional version and file", () => {
  assertEquals(Object.keys(VerifyArgsSchema.shape).sort(), [
    "file",
    "number",
    "version",
  ]);
  assertEquals(VerifyArgsSchema.safeParse({ number: 140 }).success, true);
  assertEquals(VerifyArgsSchema.safeParse({}).success, false);
  assertEquals(
    VerifyArgsSchema.safeParse({ number: 140, version: 1.5 }).success,
    false,
  );
});

Deno.test("diff takes a number, a repo, a full commit ID and a path", () => {
  const commit = "a".repeat(40);
  assertEquals(Object.keys(DiffArgsSchema.shape).sort(), [
    "commit",
    "number",
    "path",
    "repo",
    "version",
  ]);
  const ok = { number: 140, repo: "/r", commit, path: "s.json" };
  assertEquals(DiffArgsSchema.safeParse(ok).success, true);
  assertEquals(
    DiffArgsSchema.safeParse({ ...ok, commit: "a".repeat(64) }).success,
    true,
  );
  for (const bad of ["abc1234", "A".repeat(40), "g".repeat(40), "HEAD"]) {
    assertEquals(
      DiffArgsSchema.safeParse({ ...ok, commit: bad }).success,
      false,
      bad,
    );
  }
});

// --- AC1 / AC2: recompute from the live record ---------------------------

Deno.test("AC1: a stored hash equal to the recomputed one is a match, with the hash", async () => {
  const calls = useCapture([requestRecord()]);
  const [item, ...rest] = await behaviour.verify({ number: 140 });
  assertEquals(rest, []);
  assertEquals(item.verdict, "match");
  assertEquals(item.version, 3);
  assertEquals(item.computedHash, HASH_V3);
  assertEquals(item.storedHash, HASH_V3);
  assertStringIncludes(item.line, "match");
  assertStringIncludes(item.line, HASH_V3);
  assertEquals(calls, [["capture", "request"]]);
});

Deno.test("AC2: a stored hash that differs from the content is a mismatch naming both", async () => {
  const stored = "0".repeat(64);
  useCapture([requestRecord({
    agreements: [{
      specVersion: 3,
      agreedBy: "user-owner",
      agreedAt: "2026-11-29T20:40:57.330Z",
      specHash: stored,
    }],
  })]);
  const [item] = await behaviour.verify({ number: 140 });
  assertEquals(item.verdict, "mismatch");
  assertEquals(item.storedHash, stored);
  assertEquals(item.computedHash, HASH_V3);
  assertStringIncludes(item.line, "mismatch");
  assertStringIncludes(item.line, stored);
  assertStringIncludes(item.line, HASH_V3);
});

Deno.test("the hash is Capture's rule: keys sorted at every depth, no spaces", async () => {
  // Same content with every object's keys reversed must hash the same.
  const reverse = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(reverse);
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(o).sort().reverse().map((k) => [k, reverse(o[k])]),
      );
    }
    return v;
  };
  const content = reverse(contentV3()) as Record<string, unknown>;
  (content.scope as { in: string[] }).in.push("Ünïcode — kept as is");
  const expected = await hashOf(content);
  useCapture([requestRecord({
    specifications: [{ version: 3, status: "agreed", content }],
    agreements: [{ specVersion: 3, specHash: expected }],
  })]);
  const [item] = await behaviour.verify({ number: 140 });
  assertEquals(item.computedHash, expected);
  assertEquals(item.verdict, "match");
});

Deno.test("T762-2: the latest agreed version is the default; a named one is used when given", async () => {
  const hashV2 = await hashOf(contentV2());
  useCapture([requestRecord({
    agreements: [
      { specVersion: 2, specHash: hashV2 },
      { specVersion: 3, specHash: HASH_V3 },
    ],
  })]);
  const [latest] = await behaviour.verify({ number: 140 });
  assertEquals(latest.version, 3);
  assertEquals(latest.computedHash, HASH_V3);
  const [named] = await behaviour.verify({ number: 140, version: 2 });
  assertEquals(named.version, 2);
  assertEquals(named.verdict, "match");
  assertEquals(named.computedHash, hashV2);
});

Deno.test("T762-2: a newer proposed version doesn't move the default off the latest agreed one", async () => {
  const proposed = contentV3();
  proposed.desiredOutcome = "Proposed after version 3 was agreed.";
  useCapture([requestRecord({
    status: "ready_for_agreement",
    specifications: [
      { version: 3, status: "agreed", content: contentV3() },
      { version: 4, status: "proposed", content: proposed },
    ],
  })]);
  const [item] = await behaviour.verify({ number: 140 });
  assertEquals(item.version, 3);
  assertEquals(item.verdict, "match");
  assertEquals(item.computedHash, HASH_V3);
  await withTempDir(async (dir) => {
    const commit = await repoWith(dir, "c.json", JSON.stringify(contentV3()));
    const items = await behaviour.diff({
      number: 140,
      repo: dir,
      commit,
      path: "c.json",
    });
    assertEquals(items.map((i) => [i.kind, i.version]), [["same", 3]]);
  });
});

Deno.test("the latest agreement wins even when agreements are listed out of order", async () => {
  const hashV2 = await hashOf(contentV2());
  useCapture([requestRecord({
    agreements: [
      { specVersion: 3, specHash: HASH_V3 },
      { specVersion: 2, specHash: hashV2 },
    ],
  })]);
  const [item] = await behaviour.verify({ number: 140 });
  assertEquals(item.version, 3);
});

// --- AC5 and T762-1: files ------------------------------------------------

Deno.test("AC5: an outcome-spec/v1 file is hashed by its specification part only", async () => {
  await withTempDir(async (dir) => {
    useCapture([requestRecord()]);
    const file = `${dir}/140.outcome-spec.json`;
    // The whole document: request, agreement, participants and exportedAt
    // all sit outside the specification, which keeps version and changeSummary.
    await Deno.writeTextFile(file, JSON.stringify(DOC_140, null, 2));
    const [item] = await behaviour.verify({ number: 140, file });
    assertEquals(item.verdict, "match");
    assertEquals(item.computedHash, HASH_V3);
    assertEquals(item.source, file);
    assertStringIncludes(item.line, file);
  });
});

Deno.test("AC5: no participant name or email reaches the stored record", async () => {
  await withTempDir(async (dir) => {
    const doc = structuredClone(DOC_140);
    doc.participants = [{
      role: "outcome_owner",
      name: "Robin Sample",
      email: "robin@example.org",
    }];
    doc.agreement.agreedBy = {
      name: "Robin Sample",
      email: "robin@example.org",
    };
    const file = `${dir}/doc.json`;
    await Deno.writeTextFile(file, JSON.stringify(doc));
    const { writes, ctx } = context();
    await model.methods.verify.execute({ number: 140, file }, ctx);
    assertEquals(writes.length, 1);
    const text = JSON.stringify(writes[0].data);
    for (const word of ["Robin", "robin@", "Pat Example", "pat@example.com"]) {
      assert(!text.includes(word), `${word} is in the stored record`);
    }
    assertEquals(VerifyResultSchema.safeParse(writes[0].data).success, true);
  });
});

Deno.test("T762-1: a bare specification file is hashed the same way", async () => {
  await withTempDir(async (dir) => {
    useCapture([requestRecord()]);
    const bare = `${dir}/bare.json`;
    await Deno.writeTextFile(bare, JSON.stringify(DOC_140.specification));
    const [a] = await behaviour.verify({ number: 140, file: bare });
    assertEquals(a.verdict, "match");
    assertEquals(a.computedHash, HASH_V3);
    const plain = `${dir}/plain.json`;
    await Deno.writeTextFile(plain, JSON.stringify(contentV3()));
    const [b] = await behaviour.verify({ number: 140, file: plain });
    assertEquals(b.computedHash, HASH_V3);
  });
});

Deno.test("a file whose content differs is a mismatch against the agreed hash", async () => {
  await withTempDir(async (dir) => {
    useCapture([requestRecord()]);
    const edited = contentV3();
    edited.problemStatement = "Edited by hand.";
    const file = `${dir}/edited.json`;
    await Deno.writeTextFile(file, JSON.stringify(edited));
    const [item] = await behaviour.verify({ number: 140, file });
    assertEquals(item.verdict, "mismatch");
    assertEquals(item.storedHash, HASH_V3);
    assertEquals(item.computedHash, await hashOf(edited));
  });
});

Deno.test("a file that is not JSON or holds no spec is unreadable, with the reason", async () => {
  await withTempDir(async (dir) => {
    useCapture([requestRecord()]);
    const broken = `${dir}/broken.json`;
    await Deno.writeTextFile(broken, "{");
    const [a] = await behaviour.verify({ number: 140, file: broken });
    assertEquals(a.verdict, "unreadable");
    assert(a.reason && a.reason.length > 0);
    assertStringIncludes(a.line, "unreadable");
    for (const body of ["[]", "null", '"text"', '{"format":"x"}']) {
      const file = `${dir}/other.json`;
      await Deno.writeTextFile(file, body);
      const [b] = await behaviour.verify({ number: 140, file });
      assertEquals(b.verdict, "unreadable", body);
      assertEquals(b.computedHash, undefined, body);
    }
  });
});

// --- AC6 --------------------------------------------------------------------

Deno.test("AC6: a request with no agreement is not agreed, with the proposal's hash (issue #3)", async () => {
  const proposed = contentV3();
  useCapture([requestRecord({
    status: "ready_for_agreement",
    specifications: [
      { version: 1, status: "superseded", content: contentV2() },
      { version: 2, status: "proposed", content: proposed },
    ],
    agreements: [],
  })]);
  const [item] = await behaviour.verify({ number: 140 });
  assertEquals(item.verdict, "not agreed");
  assertEquals(item.version, 2);
  assertEquals(item.status, "ready_for_agreement");
  assertEquals(item.computedHash, await hashOf(proposed));
  assertEquals(item.storedHash, undefined);
  assertStringIncludes(item.line, "not agreed");
});

Deno.test("AC6: a named version that was never agreed is not agreed", async () => {
  useCapture([requestRecord()]);
  const [item] = await behaviour.verify({ number: 140, version: 2 });
  assertEquals(item.verdict, "not agreed");
  assertEquals(item.version, 2);
  assertEquals(item.computedHash, await hashOf(contentV2()));
});

Deno.test("AC6: a request with no spec at all is not agreed, with no hash", async () => {
  useCapture([requestRecord({ specifications: [], agreements: [] })]);
  const [item] = await behaviour.verify({ number: 140 });
  assertEquals(item.verdict, "not agreed");
  assertEquals(item.computedHash, undefined);
});

Deno.test("AC6: a missing file fails with the reason and stores nothing", async () => {
  await withTempDir(async (dir) => {
    const { writes, ctx } = context();
    const file = `${dir}/absent.json`;
    const error = await assertRejects(() =>
      model.methods.verify.execute({ number: 140, file }, ctx)
    );
    assertStringIncludes((error as Error).message, file);
    assertStringIncludes((error as Error).message, "not found");
    assertEquals(writes, []);
  });
});

Deno.test("an unknown request, or a version it does not have, fails and stores nothing", async () => {
  const { writes, ctx } = context();
  const a = await assertRejects(() =>
    model.methods.verify.execute({ number: 999 }, ctx)
  );
  assertStringIncludes((a as Error).message, "#999");
  const b = await assertRejects(() =>
    model.methods.verify.execute({ number: 140, version: 9 }, ctx)
  );
  assertStringIncludes((b as Error).message, "version 9");
  assertEquals(writes, []);
});

// --- AC3 / AC4: diff a copy at a commit ------------------------------------

Deno.test("AC3: one changed criterion text and one added scope item list exactly those two paths", async () => {
  await withTempDir(async (dir) => {
    useCapture([requestRecord()]);
    const copy = structuredClone(DOC_140);
    const oldText = copy.specification.acceptanceCriteria[1].text;
    copy.specification.acceptanceCriteria[1].text = "A changed criterion.";
    const added = "An added scope item.";
    copy.specification.scope.in.push(added);
    const index = copy.specification.scope.in.length - 1;
    const path = "specs/140.outcome-spec.json";
    const commit = await repoWith(dir, path, JSON.stringify(copy, null, 2));
    // A later commit puts the agreed spec back: diff must read the commit
    // it was given, not the newest one.
    await Deno.writeTextFile(`${dir}/${path}`, JSON.stringify(DOC_140));
    await git(dir, "commit", "-q", "--no-verify", "-am", "agreed again");
    assert((await git(dir, "rev-parse", "HEAD")) !== commit);
    const items = await behaviour.diff({
      number: 140,
      repo: dir,
      commit,
      path,
    });
    assertEquals(items.map((i) => i.field), [
      "acceptanceCriteria[1].text",
      `scope.in[${index}]`,
    ]);
    assertEquals(items[0].agreedValue, JSON.stringify(oldText));
    assertEquals(items[0].copyValue, JSON.stringify("A changed criterion."));
    assertEquals(items[1].agreedValue, undefined);
    assertEquals(items[1].copyValue, JSON.stringify(added));
    assertStringIncludes(items[0].line, oldText);
    assertStringIncludes(items[0].line, "A changed criterion.");
    assertStringIncludes(items[1].line, added);
    assertStringIncludes(items[1].line, "absent");
  });
});

Deno.test("a field the copy lacks is listed with the agreed value and the copy absent", async () => {
  await withTempDir(async (dir) => {
    useCapture([requestRecord()]);
    const copy = contentV3();
    delete copy.desiredOutcome;
    (copy.recipe as Record<string, unknown>).whenEmpty = "Changed.";
    const commit = await repoWith(dir, "c.json", JSON.stringify(copy));
    const items = await behaviour.diff({
      number: 140,
      repo: dir,
      commit,
      path: "c.json",
    });
    assertEquals(items.map((i) => i.field), [
      "desiredOutcome",
      "recipe.whenEmpty",
    ]);
    assertEquals(
      items[0].agreedValue,
      JSON.stringify(contentV3().desiredOutcome),
    );
    assertEquals(items[0].copyValue, undefined);
    assertEquals(
      items[1].agreedValue,
      JSON.stringify("Nothing was installed."),
    );
  });
});

Deno.test("a value that changes type is listed at its own path, not inside it", async () => {
  await withTempDir(async (dir) => {
    useCapture([requestRecord()]);
    const copy = contentV3();
    copy.effects = "write";
    copy.constraints = {};
    const commit = await repoWith(dir, "c.json", JSON.stringify(copy));
    const items = await behaviour.diff({
      number: 140,
      repo: dir,
      commit,
      path: "c.json",
    });
    assertEquals(items.map((i) => i.field), ["constraints", "effects"]);
    assertEquals(items[1].copyValue, '"write"');
  });
});

Deno.test("AC4: an identical copy answers 'no differences'", async () => {
  await withTempDir(async (dir) => {
    useCapture([requestRecord()]);
    const path = "140.outcome-spec.json";
    const commit = await repoWith(dir, path, JSON.stringify(DOC_140));
    const items = await behaviour.diff({
      number: 140,
      repo: dir,
      commit,
      path,
    });
    assertEquals(items.length, 1);
    assertEquals(items[0].kind, "same");
    assertStringIncludes(items[0].line, "no differences");
  });
});

Deno.test("diff compares with a named agreed version when given", async () => {
  await withTempDir(async (dir) => {
    useCapture([requestRecord({
      agreements: [
        { specVersion: 2, specHash: await hashOf(contentV2()) },
        { specVersion: 3, specHash: HASH_V3 },
      ],
    })]);
    const commit = await repoWith(dir, "c.json", JSON.stringify(contentV2()));
    const latest = await behaviour.diff({
      number: 140,
      repo: dir,
      commit,
      path: "c.json",
    });
    assertEquals(latest.map((i) => i.field), ["desiredOutcome"]);
    const named = await behaviour.diff({
      number: 140,
      version: 2,
      repo: dir,
      commit,
      path: "c.json",
    });
    assertEquals(named.map((i) => i.kind), ["same"]);
  });
});

Deno.test("diff of a request with no agreement is not agreed", async () => {
  await withTempDir(async (dir) => {
    useCapture([requestRecord({ agreements: [] })]);
    const commit = await repoWith(dir, "c.json", JSON.stringify(contentV3()));
    const items = await behaviour.diff({
      number: 140,
      repo: dir,
      commit,
      path: "c.json",
    });
    assertEquals(items.map((i) => i.kind), ["not agreed"]);
    assertStringIncludes(items[0].line, "not agreed");
  });
});

Deno.test("diff of a copy that is not JSON is unreadable, with the reason", async () => {
  await withTempDir(async (dir) => {
    useCapture([requestRecord()]);
    const commit = await repoWith(dir, "c.json", "not json");
    const items = await behaviour.diff({
      number: 140,
      repo: dir,
      commit,
      path: "c.json",
    });
    assertEquals(items.map((i) => i.kind), ["unreadable"]);
    assertStringIncludes(items[0].line, "unreadable");
  });
});

Deno.test("a broken file's text never reaches verify's or diff's record", async () => {
  await withTempDir(async (dir) => {
    // Cut off mid-document, right after a name: the parser's own message
    // would quote the text around where it stopped.
    const broken = '{"participants":[{"name":"Robin Sample","email":"robin@ex';
    const file = `${dir}/broken.json`;
    await Deno.writeTextFile(file, broken);
    const commit = await repoWith(dir, "c.json", broken);
    const { writes, ctx } = context();
    await model.methods.verify.execute({ number: 140, file }, ctx);
    await model.methods.diff.execute(
      { number: 140, repo: dir, commit, path: "c.json" },
      ctx,
    );
    assertEquals(writes.length, 2);
    const items = writes.map((w) =>
      (w.data.items as Array<{ reason?: string }>)[0]
    );
    assertEquals(items.map((i) => i.reason), [
      "not valid JSON",
      "not valid JSON",
    ]);
    for (const write of writes) {
      const text = JSON.stringify(write.data);
      for (const word of ["Robin", "Sample", "robin@", "@ex"]) {
        assert(
          !text.includes(word),
          `${word} reached the ${write.specName} record`,
        );
      }
    }
  });
});

Deno.test("a colon in the folder above doesn't let a plain folder pass for a repository", async () => {
  await withTempDir(async (dir) => {
    // GIT_CEILING_DIRECTORIES is a ":"-separated list, so a ceiling such as
    // <dir>/a:b/sub would split and stop nothing.
    const repo = `${dir}/a:b/sub`;
    await Deno.mkdir(repo, { recursive: true });
    const commit = await repoWith(repo, "c.json", JSON.stringify(contentV3()));
    await Deno.mkdir(`${repo}/plain`);
    const { writes, ctx } = context();
    const error = await assertRejects(() =>
      model.methods.diff.execute(
        { number: 140, repo: `${repo}/plain`, commit, path: "c.json" },
        ctx,
      )
    );
    assertStringIncludes((error as Error).message, `${repo}/plain`);
    assertEquals(writes, []);
    // The repository itself, under the same colon, still works.
    useCapture([requestRecord()]);
    const items = await behaviour.diff({
      number: 140,
      repo,
      commit,
      path: "c.json",
    });
    assertEquals(items.map((i) => i.kind), ["same"]);
  });
});

Deno.test("a bare repository is read from its own folder", async () => {
  await withTempDir(async (dir) => {
    const commit = await repoWith(
      `${dir}`,
      "c.json",
      JSON.stringify(contentV3()),
    );
    await git(dir, "clone", "-q", "--bare", "--template=", ".", "bare.git");
    useCapture([requestRecord()]);
    const kinds = await behaviour.diff({
      number: 140,
      repo: `${dir}/bare.git`,
      commit,
      path: "c.json",
    }).then((items) => items.map((i) => i.kind), (e) => [`failed: ${e}`]);
    assertEquals(kinds, ["same"]);
  });
});

Deno.test("a caller's GIT_DIR and GIT_WORK_TREE don't redirect diff to another repository", async () => {
  await withTempDir(async (dir) => {
    const mine = `${dir}/mine`;
    const other = `${dir}/other`;
    await Deno.mkdir(mine);
    await Deno.mkdir(other);
    const commit = await repoWith(mine, "c.json", JSON.stringify(contentV3()));
    await repoWith(other, "c.json", "{}");
    const saved = ["GIT_DIR", "GIT_WORK_TREE"].map((k) => Deno.env.get(k));
    Deno.env.set("GIT_DIR", `${other}/.git`);
    Deno.env.set("GIT_WORK_TREE", other);
    try {
      useCapture([requestRecord()]);
      const kinds = await behaviour.diff({
        number: 140,
        repo: mine,
        commit,
        path: "c.json",
      }).then((items) => items.map((i) => i.kind), (e) => [`failed: ${e}`]);
      assertEquals(kinds, ["same"]);
    } finally {
      ["GIT_DIR", "GIT_WORK_TREE"].forEach((k, i) =>
        saved[i] === undefined ? Deno.env.delete(k) : Deno.env.set(k, saved[i]!)
      );
    }
  });
});

Deno.test("P1: the repository given with a trailing slash, or through a link, is still its top folder", async () => {
  await withTempDir(async (dir) => {
    const repo = `${dir}/repo`;
    await Deno.mkdir(repo);
    const commit = await repoWith(repo, "c.json", JSON.stringify(contentV3()));
    await Deno.symlink(repo, `${dir}/link`);
    for (const given of [`${repo}/`, `${dir}/link`, `${dir}/link/`]) {
      useCapture([requestRecord()]);
      const kinds = await behaviour.diff({
        number: 140,
        repo: given,
        commit,
        path: "c.json",
      }).then((items) => items.map((i) => i.kind), (e) => [`failed: ${e}`]);
      assertEquals(kinds, ["same"], given);
    }
  });
});

Deno.test("a plain folder inside a repository is not taken for that repository", async () => {
  await withTempDir(async (dir) => {
    const commit = await repoWith(dir, "c.json", JSON.stringify(contentV3()));
    await Deno.mkdir(`${dir}/sub`);
    const { writes, ctx } = context();
    const error = await assertRejects(() =>
      model.methods.diff.execute(
        { number: 140, repo: `${dir}/sub`, commit, path: "c.json" },
        ctx,
      )
    );
    assertStringIncludes((error as Error).message, `${dir}/sub`);
    assertEquals(writes, []);
    // The repository's own top folder still works.
    useCapture([requestRecord()]);
    const items = await behaviour.diff({
      number: 140,
      repo: dir,
      commit,
      path: "c.json",
    });
    assertEquals(items.map((i) => i.kind), ["same"]);
  });
});

Deno.test("AC6: an unknown commit fails with the reason and stores nothing", async () => {
  await withTempDir(async (dir) => {
    await repoWith(dir, "c.json", "{}");
    const { writes, ctx } = context();
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const error = await assertRejects(() =>
      model.methods.diff.execute(
        { number: 140, repo: dir, commit, path: "c.json" },
        ctx,
      )
    );
    assertStringIncludes((error as Error).message, commit);
    assertStringIncludes((error as Error).message, "unknown commit");
    assertEquals(writes, []);
  });
});

Deno.test("AC6: a file missing from the commit fails with the reason and stores nothing", async () => {
  await withTempDir(async (dir) => {
    const commit = await repoWith(dir, "c.json", "{}");
    const { writes, ctx } = context();
    const error = await assertRejects(() =>
      model.methods.diff.execute(
        { number: 140, repo: dir, commit, path: "absent.json" },
        ctx,
      )
    );
    assertStringIncludes((error as Error).message, "absent.json");
    assertStringIncludes((error as Error).message, "not in commit");
    assertEquals(writes, []);
  });
});

/** Every file under `dir` with its SHA-256, to show nothing was written there. */
async function filesUnder(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (d: string) => {
    for await (const e of Deno.readDir(d)) {
      const p = `${d}/${e.name}`;
      if (e.isDirectory) await walk(p);
      else {
        const h = await crypto.subtle.digest("SHA-256", await Deno.readFile(p));
        out[p.slice(dir.length)] = [...new Uint8Array(h)]
          .map((b) => b.toString(16).padStart(2, "0")).join("");
      }
    }
  };
  await walk(dir);
  return out;
}

Deno.test("R1: in a partial clone, diff fetches nothing, writes nothing and says why", async () => {
  await withTempDir(async (dir) => {
    const src = `${dir}/src`;
    await Deno.mkdir(src);
    const commit = await repoWith(src, "c.json", JSON.stringify(contentV3()));
    await git(src, "config", "uploadpack.allowFilter", "true");
    await git(
      dir,
      "clone",
      "-q",
      "--template=",
      "--filter=blob:none",
      "--no-checkout",
      `file://${src}`,
      "pc",
    );
    const objects = `${dir}/pc/.git/objects`;
    const before = await filesUnder(objects);
    const { writes, ctx } = context();
    const error = await assertRejects(() =>
      model.methods.diff.execute(
        { number: 140, repo: `${dir}/pc`, commit, path: "c.json" },
        ctx,
      )
    );
    assertStringIncludes((error as Error).message, "not stored in");
    assertEquals(writes, []);
    assertEquals(await filesUnder(objects), before);
    // Control: plain git in the same clone does fetch the missing file.
    await git(`${dir}/pc`, "show", `${commit}:c.json`);
    assert(
      Object.keys(await filesUnder(objects)).length >
        Object.keys(before).length,
      "control: git fetches into the clone",
    );
  });
});

/** The real git's path, found on PATH. */
async function realGit(): Promise<string> {
  for (const d of (Deno.env.get("PATH") ?? "").split(":")) {
    try {
      if ((await Deno.stat(`${d}/git`)).isFile) return `${d}/git`;
    } catch { /* not here */ }
  }
  throw new Error("no git on PATH");
}

/**
 * Run `fn` with testdata/stub-git/git first on PATH and HOME set to `dir`.
 * The stub answers `git version` with `version`, logs each call's first
 * argument to the returned log file, and hands every other call to the real
 * git. The test command allows running the stub by its path.
 */
async function withStubGit<T>(
  dir: string,
  version: string,
  fn: (log: string) => Promise<T>,
): Promise<T> {
  const bin = new URL("testdata/stub-git", HERE).pathname;
  const log = `${dir}/stub-git-calls`;
  await Deno.writeTextFile(log, "");
  await Deno.writeTextFile(`${dir}/stub-git-version`, `${version}\n`);
  await Deno.writeTextFile(`${dir}/stub-git-real`, await realGit());
  const saved = ["PATH", "HOME"].map((k) => Deno.env.get(k));
  Deno.env.set("PATH", `${bin}:${saved[0] ?? "/usr/bin:/bin"}`);
  Deno.env.set("HOME", dir);
  try {
    return await fn(log);
  } finally {
    ["PATH", "HOME"].forEach((k, i) =>
      saved[i] === undefined ? Deno.env.delete(k) : Deno.env.set(k, saved[i]!)
    );
  }
}

Deno.test("C1: diff refuses a git older than 2.44 before any other git call, and stores nothing", async () => {
  for (
    const [version, found] of [
      ["git version 2.43.0", "2.43.0"],
      ["git version 2.39.5 (Apple Git-154)", "2.39.5 (Apple Git-154)"],
      ["git version 1.99.9", "1.99.9"],
      ["no version here", "no version here"],
    ]
  ) {
    await withTempDir(async (dir) => {
      const repo = `${dir}/repo`;
      await Deno.mkdir(repo);
      const commit = await repoWith(
        repo,
        "c.json",
        JSON.stringify(contentV3()),
      );
      const { writes, ctx } = context();
      await withStubGit(dir, version, async (log) => {
        const error = await assertRejects(() =>
          model.methods.diff.execute(
            { number: 140, repo, commit, path: "c.json" },
            ctx,
          )
        );
        assertStringIncludes((error as Error).message, "needs git 2.44");
        assertStringIncludes((error as Error).message, found);
        assertEquals(await Deno.readTextFile(log), "version\n", version);
      });
      assertEquals(writes, [], version);
    });
  }
});

Deno.test("C1: git 2.44.0 or any newer version is accepted, with or without a suffix", async () => {
  for (
    const version of [
      "git version 2.44.0",
      "git version 2.45.1.windows.1",
      "git version 3.0.0",
    ]
  ) {
    await withTempDir(async (dir) => {
      const repo = `${dir}/repo`;
      await Deno.mkdir(repo);
      const commit = await repoWith(
        repo,
        "c.json",
        JSON.stringify(contentV3()),
      );
      await withStubGit(dir, version, async (log) => {
        useCapture([requestRecord()]);
        const kinds = await behaviour.diff({
          number: 140,
          repo,
          commit,
          path: "c.json",
        }).then((items) => items.map((i) => i.kind), (e) => [`failed: ${e}`]);
        assertEquals(kinds, ["same"], version);
        assertEquals(
          (await Deno.readTextFile(log)).split("\n")[0],
          "version",
          version,
        );
      });
    });
  }
});

Deno.test("C2: a file on disk but not in the commit is not in the commit, with no talk of partial clones", async () => {
  await withTempDir(async (dir) => {
    const commit = await repoWith(dir, "c.json", "{}");
    await Deno.writeTextFile(`${dir}/later.json`, "{}");
    const { writes, ctx } = context();
    const error = await assertRejects(() =>
      model.methods.diff.execute(
        { number: 140, repo: dir, commit, path: "later.json" },
        ctx,
      )
    );
    const message = (error as Error).message;
    assertStringIncludes(message, `later.json is not in commit ${commit}`);
    assert(!message.includes("not stored"), message);
    assert(!message.includes("partial clone"), message);
    assertEquals(writes, []);
  });
});

Deno.test("C2: in a partial clone without trees, a path in the commit is not called missing for sure", async () => {
  await withTempDir(async (dir) => {
    const src = `${dir}/src`;
    await Deno.mkdir(src);
    const commit = await repoWith(src, "c.json", JSON.stringify(contentV3()));
    await git(src, "config", "uploadpack.allowFilter", "true");
    await git(
      dir,
      "clone",
      "-q",
      "--template=",
      "--filter=tree:0",
      "--no-checkout",
      `file://${src}`,
      "pc",
    );
    const objects = `${dir}/pc/.git/objects`;
    const before = await filesUnder(objects);
    const { writes, ctx } = context();
    const error = await assertRejects(() =>
      model.methods.diff.execute(
        { number: 140, repo: `${dir}/pc`, commit, path: "c.json" },
        ctx,
      )
    );
    assertStringIncludes(
      (error as Error).message,
      `c.json is not in commit ${commit}, or this partial clone doesn't hold it`,
    );
    assertEquals(writes, []);
    assertEquals(await filesUnder(objects), before);
  });
});

Deno.test("C3: a path naming a folder or a signed gitlink is not a file, and runs no program from the repository's config", async () => {
  await withTempDir(async (dir) => {
    const repo = `${dir}/repo`;
    await Deno.mkdir(repo);
    await repoWith(repo, "d/c.json", JSON.stringify(contentV3()));
    // A commit object carrying a signature header, which `git show` would
    // hand to gpg.program when log.showSignature is set.
    const tree = await git(repo, "rev-parse", "HEAD^{tree}");
    const signed = [
      `tree ${tree}`,
      "author Test <test@example.invalid> 1700000000 +0000",
      "committer Test <test@example.invalid> 1700000000 +0000",
      "gpgsig -----BEGIN PGP SIGNATURE-----",
      " ",
      " iQEzBAABCAAdFiEE",
      " -----END PGP SIGNATURE-----",
      "",
      "signed",
      "",
    ].join("\n");
    const file = `${dir}/signed.txt`;
    await Deno.writeTextFile(file, signed);
    const sig = await git(repo, "hash-object", "-t", "commit", "-w", file);
    await git(
      repo,
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${sig},sub`,
    );
    await git(repo, "commit", "-q", "--no-verify", "-m", "gitlink");
    const commit = await git(repo, "rev-parse", "HEAD");
    const marker = `${dir}/gpg-ran`;
    await Deno.writeTextFile(
      `${dir}/gpg.sh`,
      `#!/bin/sh\ntouch '${marker}'\nexit 1\n`,
    );
    await Deno.chmod(`${dir}/gpg.sh`, 0o755);
    await git(repo, "config", "log.showSignature", "true");
    await git(repo, "config", "gpg.program", `${dir}/gpg.sh`);
    for (const path of ["sub", "d"]) {
      const { writes, ctx } = context();
      const error = await assertRejects(() =>
        model.methods.diff.execute({ number: 140, repo, commit, path }, ctx)
      );
      assertStringIncludes(
        (error as Error).message,
        `${path} at commit ${commit} is not a file`,
      );
      assertEquals(writes, [], path);
    }
    const ran = await Deno.stat(marker).then(() => true, () => false);
    assertEquals(ran, false, "gpg.program ran");
  });
});

Deno.test("a folder that is not a git repository fails and stores nothing", async () => {
  await withTempDir(async (dir) => {
    const { writes, ctx } = context();
    await assertRejects(() =>
      model.methods.diff.execute(
        { number: 140, repo: dir, commit: "a".repeat(40), path: "c.json" },
        ctx,
      )
    );
    assertEquals(writes, []);
  });
});

// --- Wiring and read-only ----------------------------------------------------

Deno.test("verify and diff each write one resource with their arguments", async () => {
  using verifyStub = stub(behaviour, "verify", () => Promise.resolve([]));
  using diffStub = stub(behaviour, "diff", () => Promise.resolve([]));
  const { writes, ctx } = context();
  const v = { number: 140 };
  await model.methods.verify.execute(v, ctx);
  assertSpyCallArgs(verifyStub, 0, [v]);
  const d = { number: 140, repo: "/r", commit: "a".repeat(40), path: "p" };
  await model.methods.diff.execute(d, ctx);
  assertSpyCallArgs(diffStub, 0, [d]);
  assertEquals(writes.map((w) => w.specName), ["verification", "diff"]);
  assertEquals(writes[0].data.args, v);
  assertEquals(writes[1].data.args, d);
  assertEquals(VerifyResultSchema.safeParse(writes[0].data).success, true);
  assertEquals(DiffResultSchema.safeParse(writes[1].data).success, true);
});

Deno.test("verify and diff change no file, commit or Capture record", async () => {
  await withTempDir(async (dir) => {
    const record = requestRecord();
    const before = JSON.stringify(record);
    useCapture([record]);
    const copy = JSON.stringify(DOC_140);
    const commit = await repoWith(dir, "c.json", copy);
    const head = await git(dir, "rev-parse", "HEAD");
    const tree = await git(dir, "status", "--porcelain");
    await behaviour.verify({ number: 140, file: `${dir}/c.json` });
    await behaviour.diff({ number: 140, repo: dir, commit, path: "c.json" });
    assertEquals(JSON.stringify(record), before);
    assertEquals(await Deno.readTextFile(`${dir}/c.json`), copy);
    assertEquals(await git(dir, "rev-parse", "HEAD"), head);
    assertEquals(await git(dir, "status", "--porcelain"), tree);
  });
});

Deno.test("the model version is bumped with an upgrade that keeps every setting", async () => {
  assertEquals(model.version, "2026.12.26.1");
  const manifest = await Deno.readTextFile(
    new URL("../../manifest.yaml", HERE),
  );
  assertStringIncludes(manifest, `\nversion: "${model.version}"\n`);
  const last = model.upgrades.at(-1)!;
  assertEquals(last.toVersion, model.version);
  const old = { specDirs: "/a,/b" };
  assertEquals(last.upgradeAttributes(old), old);
});
