/**
 * Tests for the export method of @puddleworks/capture-spec (Capture
 * request #775). They run the real behaviour against a fake Capture
 * `request` record and temp folders, with no network.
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
  ExportArgsSchema,
  ExportResultSchema,
  model,
} from "./capture_spec.ts";

const HERE = new URL("./", import.meta.url);
const DOC_140 = JSON.parse(
  await Deno.readTextFile(new URL("testdata/spec140.json", HERE)),
);
const ID = "377b1276-cf00-4f5f-a59f-99a588961f57";
const HASH_V3 =
  "74a0dda1ea09aa5a00e58862f53f27d17f7171119058eea8984dd952c8f9933b";
const AGREED_AT = "2026-11-29T20:40:57.330Z";
const NAMES = ["Pat Example", "pat@example.com", "Robin Sample", "robin@"];

function contentV3(): Record<string, unknown> {
  const { version: _v, changeSummary: _c, ...content } = structuredClone(
    DOC_140.specification,
  );
  return content;
}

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

type Overrides = {
  id?: string;
  number?: number;
  status?: string;
  /** null leaves the title out. */
  title?: string | null;
  specifications?: unknown[];
  agreements?: unknown[];
};

/** A Capture `request` record as Capture's store writes it, with people on it. */
function request(o: Overrides = {}) {
  const id = o.id ?? ID;
  return {
    name: `request-${id}`,
    attributes: {
      id,
      number: o.number ?? 140,
      ...(o.title === null
        ? {}
        : { title: o.title ?? "Install a pinned CLI with verification" }),
      status: o.status ?? "building",
      outcomeOwnerId: "user-owner",
      participants: [
        {
          userId: "user-owner",
          role: "outcome_owner",
          name: "Pat Example",
          email: "pat@example.com",
        },
        {
          userId: "user-2",
          role: "builder",
          name: "Robin Sample",
          email: "robin@example.org",
        },
      ],
      specifications: o.specifications ?? [
        {
          version: 3,
          status: "agreed",
          content: contentV3(),
          changeSummary: "Why version 3 changed.",
          createdBy: "user-owner",
        },
      ],
      agreements: o.agreements ?? [
        {
          specVersion: 3,
          agreedBy: "user-owner",
          agreedAt: AGREED_AT,
          specHash: HASH_V3,
        },
      ],
    },
  };
}

function useCapture(records: unknown[]) {
  behaviour.useReader((_model, spec) =>
    Promise.resolve(
      spec === "request"
        ? records as Array<{ name: string; attributes: unknown }>
        : [],
    )
  );
}

async function withTempDir(fn: (dir: string) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "capture-spec-775-" });
  try {
    await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** Every file under `dir`, relative, sorted. */
async function files(dir: string, at = ""): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of Deno.readDir(`${dir}${at}`)) {
    const rel = `${at}/${entry.name}`;
    if (entry.isDirectory) out.push(`${rel}/`, ...(await files(dir, rel)));
    else out.push(rel);
  }
  return out.sort();
}

const SPEC_PATH = `/spec/requests/${ID}/outcome-spec.v3.json`;
const PROV_PATH = `/spec/requests/${ID}/outcome-spec.v3.provenance.json`;

// --- Inputs -------------------------------------------------------------------

Deno.test("export takes request numbers, an optional version and a folder", () => {
  assertEquals(Object.keys(ExportArgsSchema.shape).sort(), [
    "folder",
    "numbers",
    "version",
  ]);
  const ok = { numbers: [140], folder: "/x" };
  assertEquals(ExportArgsSchema.safeParse(ok).success, true);
  assertEquals(
    ExportArgsSchema.safeParse({ ...ok, numbers: [] }).success,
    false,
  );
  assertEquals(
    ExportArgsSchema.safeParse({ ...ok, numbers: [1.5] }).success,
    false,
  );
  assertEquals(ExportArgsSchema.safeParse({ numbers: [140] }).success, false);
  // A named version only makes sense for one request.
  assertEquals(
    ExportArgsSchema.safeParse({ ...ok, numbers: [140, 141], version: 2 })
      .success,
    false,
  );
  assertEquals(
    ExportArgsSchema.safeParse({ ...ok, version: 2 }).success,
    true,
  );
});

// --- AC1 / AC2 / T775-3 ------------------------------------------------------

Deno.test("AC1: the written spec reproduces the agreed hash, as agreed, with no person in it", async () => {
  await withTempDir(async (dir) => {
    useCapture([request()]);
    const [item, ...rest] = await behaviour.export({
      numbers: [140],
      folder: dir,
    });
    assertEquals(rest, []);
    assertEquals(item.answer, "written");
    assertEquals(item.path, `${dir}${SPEC_PATH}`);
    const text = await Deno.readTextFile(`${dir}${SPEC_PATH}`);
    const written = JSON.parse(text);
    // The specification object only, exactly as agreed: same keys in the
    // same order, no version, no changeSummary, nothing added.
    assertEquals(Object.keys(written), Object.keys(contentV3()));
    assertEquals(written, contentV3());
    assertEquals(await hashOf(written), HASH_V3);
    for (const word of NAMES) {
      assert(!text.includes(word), `${word} is in the spec file`);
    }
    assertStringIncludes(item.line, "written");
    assertStringIncludes(item.line, HASH_V3);
  });
});

Deno.test("T775-3: files go under spec/requests/<request id>/ in the folder given", async () => {
  await withTempDir(async (dir) => {
    useCapture([request()]);
    await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(await files(dir), [
      "/spec/",
      "/spec/requests/",
      `/spec/requests/${ID}/`,
      SPEC_PATH,
      PROV_PATH,
    ]);
  });
});

Deno.test("AC2: the provenance record names the request, version, hash and agreed date and no person", async () => {
  await withTempDir(async (dir) => {
    useCapture([request()]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.provenancePath, `${dir}${PROV_PATH}`);
    const text = await Deno.readTextFile(`${dir}${PROV_PATH}`);
    assertEquals(JSON.parse(text), {
      requestId: ID,
      title: "Install a pinned CLI with verification",
      version: 3,
      specHash: HASH_V3,
      agreedAt: AGREED_AT,
    });
    for (const word of [...NAMES, "user-owner"]) {
      assert(!text.includes(word), `${word} is in the provenance record`);
    }
  });
});

Deno.test("the stored export result holds no person either", async () => {
  await withTempDir(async (dir) => {
    const writes: Array<Record<string, unknown>> = [];
    await model.methods.export.execute({ numbers: [140], folder: dir }, {
      globalArgs: { specDirs: "x" },
      readModelData: (_m: string, spec?: string) =>
        Promise.resolve(spec === "request" ? [request()] : []),
      writeResource: (_s: string, name: string, data) => {
        writes.push(data);
        return Promise.resolve({ name });
      },
    });
    assertEquals(writes.length, 1);
    assertEquals(ExportResultSchema.safeParse(writes[0]).success, true);
    const text = JSON.stringify(writes[0]);
    for (const word of [...NAMES, "user-owner"]) {
      assert(!text.includes(word), `${word} is in the stored record`);
    }
  });
});

// --- AC3 ---------------------------------------------------------------------

Deno.test("AC3: content that doesn't reproduce its agreed hash fails with both hashes and leaves no file", async () => {
  await withTempDir(async (dir) => {
    const stored = "0".repeat(64);
    useCapture([request({
      agreements: [{ specVersion: 3, agreedAt: AGREED_AT, specHash: stored }],
    })]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "failed");
    assertStringIncludes(item.reason!, stored);
    assertStringIncludes(item.reason!, HASH_V3);
    assertStringIncludes(item.line, stored);
    assertStringIncludes(item.line, HASH_V3);
    assertEquals(item.path, undefined);
    assertEquals(await files(dir), []);
  });
});

Deno.test("AC3: a failed request leaves an earlier good copy alone", async () => {
  await withTempDir(async (dir) => {
    useCapture([request()]);
    await behaviour.export({ numbers: [140], folder: dir });
    const before = await Deno.readTextFile(`${dir}${SPEC_PATH}`);
    const broken = contentV3();
    broken.problemStatement = "Changed after it was agreed.";
    useCapture([request({
      specifications: [{ version: 3, status: "agreed", content: broken }],
    })]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "failed");
    // A copy was already there, so the answer mustn't claim no file is left.
    assert(!item.line.includes("no file was left"), item.line);
    assertStringIncludes(item.line, "nothing was written");
    assertEquals(await Deno.readTextFile(`${dir}${SPEC_PATH}`), before);
    assertEquals(await files(dir), [
      "/spec/",
      "/spec/requests/",
      `/spec/requests/${ID}/`,
      SPEC_PATH,
      PROV_PATH,
    ]);
  });
});

// --- AC4 / T775-2 ----------------------------------------------------------

Deno.test("AC4: an email or home path in the spec text is written unchanged and reported by field path", async () => {
  await withTempDir(async (dir) => {
    const content = contentV3();
    (content.constraints as string[]).push(
      "Mail the result to someone.else@example.net when done",
    );
    content.environment = "Runs from /Users/someone/dev/tools or ~/dev";
    (content.acceptanceCriteria as Array<{ text: string }>)[0].text +=
      " (see /home/builder/notes)";
    const hash = await hashOf(content);
    useCapture([request({
      specifications: [{ version: 3, status: "agreed", content }],
      agreements: [{ specVersion: 3, agreedAt: AGREED_AT, specHash: hash }],
    })]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "written");
    const written = JSON.parse(await Deno.readTextFile(`${dir}${SPEC_PATH}`));
    assertEquals(written, content);
    assertEquals(await hashOf(written), hash);
    const index = (content.constraints as string[]).length - 1;
    assertEquals(item.findings, [
      { field: "acceptanceCriteria[0].text", kind: "home path" },
      { field: `constraints[${index}]`, kind: "email" },
      { field: "environment", kind: "home path" },
    ]);
    assertStringIncludes(item.line, `constraints[${index}]`);
    // The detail itself is never copied into the answer.
    const answer = JSON.stringify(item);
    for (const detail of ["someone.else@", "/Users/someone", "/home/builder"]) {
      assert(!answer.includes(detail), `${detail} is in the answer`);
    }
  });
});

Deno.test("a spec with no personal detail has no findings", async () => {
  await withTempDir(async (dir) => {
    const content = contentV3();
    content.environment = "Runs from ~/dev/tools on any machine";
    const hash = await hashOf(content);
    useCapture([request({
      specifications: [{ version: 3, status: "agreed", content }],
      agreements: [{ specVersion: 3, agreedAt: AGREED_AT, specHash: hash }],
    })]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.findings, []);
  });
});

// --- AC5 -----------------------------------------------------------------------

Deno.test("AC5: a request that isn't agreed answers 'not agreed' and writes nothing", async () => {
  await withTempDir(async (dir) => {
    useCapture([request({
      status: "ready_for_agreement",
      specifications: [{
        version: 1,
        status: "proposed",
        content: contentV3(),
      }],
      agreements: [],
    })]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "not agreed");
    assertStringIncludes(item.line, "not agreed");
    assertEquals(await files(dir), []);
  });
});

Deno.test("AC5: a request being revised after an agreement is not agreed either", async () => {
  await withTempDir(async (dir) => {
    useCapture([request({ status: "discussing" })]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "not agreed");
    assertEquals(await files(dir), []);
  });
});

Deno.test("AC5: a named version that was never agreed is not agreed, even on a building request", async () => {
  await withTempDir(async (dir) => {
    const v2 = contentV3();
    v2.desiredOutcome = "Proposed, then replaced.";
    useCapture([request({
      specifications: [
        { version: 2, status: "superseded", content: v2 },
        { version: 3, status: "agreed", content: contentV3() },
      ],
    })]);
    const [item] = await behaviour.export({
      numbers: [140],
      version: 2,
      folder: dir,
    });
    assertEquals(item.answer, "not agreed");
    assertEquals(item.version, 2);
    assertEquals(await files(dir), []);
  });
});

Deno.test("AC5: running twice answers 'unchanged' the second time and keeps the files", async () => {
  await withTempDir(async (dir) => {
    useCapture([request({ status: "released" })]);
    const [first] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(first.answer, "written");
    const spec = await Deno.stat(`${dir}${SPEC_PATH}`);
    const [second] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(second.answer, "unchanged");
    assertStringIncludes(second.line, "unchanged");
    assertEquals((await Deno.stat(`${dir}${SPEC_PATH}`)).mtime, spec.mtime);
    assertEquals((await files(dir)).length, 5);
  });
});

Deno.test("a different copy already there is kept: the request fails and nothing is replaced", async () => {
  await withTempDir(async (dir) => {
    useCapture([request({ status: "agreed" })]);
    await behaviour.export({ numbers: [140], folder: dir });
    // Only the spec copy is edited by hand; its provenance record is as written.
    const edited = JSON.stringify({ version: 3, ...contentV3() });
    await Deno.writeTextFile(`${dir}${SPEC_PATH}`, edited);
    const prov = await Deno.readTextFile(`${dir}${PROV_PATH}`);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "failed");
    assertStringIncludes(item.reason!, `${dir}${SPEC_PATH}`);
    assertStringIncludes(item.reason!, "kept");
    assertEquals(await Deno.readTextFile(`${dir}${SPEC_PATH}`), edited);
    assertEquals(await Deno.readTextFile(`${dir}${PROV_PATH}`), prov);
    assertEquals((await files(dir)).length, 5);
  });
});

Deno.test("a different provenance record already there is kept too, and no spec is added", async () => {
  await withTempDir(async (dir) => {
    useCapture([request()]);
    await Deno.mkdir(`${dir}/spec/requests/${ID}`, { recursive: true });
    await Deno.writeTextFile(`${dir}${PROV_PATH}`, "someone's own notes\n");
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "failed");
    assertStringIncludes(item.reason!, `${dir}${PROV_PATH}`);
    assertEquals(
      await Deno.readTextFile(`${dir}${PROV_PATH}`),
      "someone's own notes\n",
    );
    assertEquals(await files(dir), [
      "/spec/",
      "/spec/requests/",
      `/spec/requests/${ID}/`,
      PROV_PATH,
    ]);
  });
});

Deno.test("a link at the copy's name is refused even when it leads to an identical file", async () => {
  await withTempDir(async (outer) => {
    const folder = `${outer}/repo`;
    const elsewhere = `${outer}/elsewhere`;
    await Deno.mkdir(folder);
    await Deno.mkdir(elsewhere);
    useCapture([request()]);
    await behaviour.export({ numbers: [140], folder });
    const text = await Deno.readTextFile(`${folder}${SPEC_PATH}`);
    await Deno.writeTextFile(`${elsewhere}/copy.json`, text);
    await Deno.remove(`${folder}${SPEC_PATH}`);
    await Deno.symlink(`${elsewhere}/copy.json`, `${folder}${SPEC_PATH}`);
    const [item] = await behaviour.export({ numbers: [140], folder });
    assertEquals(item.answer, "failed");
    assertStringIncludes(item.reason!, "not a plain file");
    assert((await Deno.lstat(`${folder}${SPEC_PATH}`)).isSymlink);
    assertEquals(await files(elsewhere), ["/copy.json"]);
  });
});

// --- Review round on 4f0ab45 ------------------------------------------------

Deno.test("P1: a request title holding an email or a home path is refused and never written", async () => {
  for (
    const title of [
      "Install a CLI for Pat Example <pat@example.com>",
      "Install the CLI kept in /home/pat/bin",
    ]
  ) {
    await withTempDir(async (dir) => {
      useCapture([request({ title })]);
      const [item] = await behaviour.export({ numbers: [140], folder: dir });
      assertEquals(item.answer, "failed");
      assertStringIncludes(item.reason!, "title");
      const answer = JSON.stringify(item);
      for (const detail of ["pat@example.com", "/home/pat", "Pat Example"]) {
        assert(!answer.includes(detail), `${detail} is in the answer`);
      }
      assertEquals(await files(dir), []);
    });
  }
});

Deno.test("P1: a field name holding an email or home path is flagged without repeating it", async () => {
  await withTempDir(async (dir) => {
    const content: Record<string, unknown> = {
      ...contentV3(),
      "pat@example.com": "Ask pat@example.com first",
      notes: { "/home/pat/x": "ok", plain: "fine" },
    };
    const hash = await hashOf(content);
    useCapture([request({
      specifications: [{ version: 3, status: "agreed", content }],
      agreements: [{ specVersion: 3, agreedAt: AGREED_AT, specHash: hash }],
    })]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "written");
    const at = Object.keys(content).indexOf("pat@example.com");
    assertEquals(item.findings, [
      { field: "notes{0}", kind: "home path" },
      { field: `{${at}}`, kind: "email" },
    ]);
    const answer = JSON.stringify(item);
    for (const detail of ["pat@", "/home/pat"]) {
      assert(!answer.includes(detail), `${detail} is in the answer`);
    }
  });
});

Deno.test("P3: a request with no title or no agreed date fails with the reason and writes nothing", async () => {
  for (
    const [o, why] of [
      [{ title: null }, "title"],
      [{ agreements: [{ specVersion: 3, specHash: HASH_V3 }] }, "agreed date"],
    ] as Array<[Overrides, string]>
  ) {
    await withTempDir(async (dir) => {
      useCapture([request(o)]);
      const [item] = await behaviour.export({ numbers: [140], folder: dir });
      assertEquals(item.answer, "failed");
      assertStringIncludes(item.reason!, why);
      assertEquals(await files(dir), []);
    });
  }
});

/** Make `fn` throw for calls whose destination is the provenance record's real name. */
function failProvenancePublish() {
  const fail = (_from: string | URL, to: string | URL) => {
    if (String(to).endsWith(".provenance.json")) {
      return Promise.reject(new Error("disk full"));
    }
    return undefined;
  };
  const link = Deno.link, rename = Deno.rename;
  const a = stub(Deno, "link", (f, t) => fail(f, t) ?? link(f, t));
  const b = stub(Deno, "rename", (f, t) => fail(f, t) ?? rename(f, t));
  return { [Symbol.dispose]: () => (a.restore(), b.restore()) };
}

Deno.test("P1: when the provenance record can't be published, the new spec is taken back too", async () => {
  await withTempDir(async (dir) => {
    useCapture([request()]);
    using _ = failProvenancePublish();
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "failed");
    assertStringIncludes(item.reason!, "disk full");
    assertEquals(await files(dir), []);
  });
});

Deno.test("P1: a folder where the provenance record goes fails the request before any spec is written", async () => {
  await withTempDir(async (dir) => {
    useCapture([request()]);
    await Deno.mkdir(`${dir}${PROV_PATH}`, { recursive: true });
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "failed");
    assertStringIncludes(item.reason!, "not a plain file");
    assertEquals(await files(dir), [
      "/spec/",
      "/spec/requests/",
      `/spec/requests/${ID}/`,
      `${PROV_PATH}/`,
    ]);
  });
});

Deno.test("P1: a run stopped between the two files is completed by the next run", async () => {
  await withTempDir(async (dir) => {
    useCapture([request()]);
    await behaviour.export({ numbers: [140], folder: dir });
    const prov = await Deno.readTextFile(`${dir}${PROV_PATH}`);
    await Deno.remove(`${dir}${PROV_PATH}`);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "written");
    assertEquals(await Deno.readTextFile(`${dir}${PROV_PATH}`), prov);
  });
});

Deno.test("P1: two runs at once with different snapshots leave one matching pair", async () => {
  await withTempDir(async (dir) => {
    const other = contentV3();
    other.desiredOutcome = "A different snapshot of version 3.";
    const snapshots = [
      request(),
      request({
        specifications: [{ version: 3, status: "agreed", content: other }],
        agreements: [{
          specVersion: 3,
          agreedAt: AGREED_AT,
          specHash: await hashOf(other),
        }],
      }),
    ];
    let calls = 0;
    behaviour.useReader((_m, spec) =>
      Promise.resolve(
        spec === "request"
          ? [snapshots[calls++ % 2]] as Array<
            { name: string; attributes: unknown }
          >
          : [],
      )
    );
    const runs = await Promise.all([
      behaviour.export({ numbers: [140], folder: dir }),
      behaviour.export({ numbers: [140], folder: dir }),
    ]);
    assertEquals(runs.map(([i]) => i.answer).sort(), ["failed", "written"]);
    const spec = JSON.parse(await Deno.readTextFile(`${dir}${SPEC_PATH}`));
    const prov = JSON.parse(await Deno.readTextFile(`${dir}${PROV_PATH}`));
    assertEquals(prov.specHash, await hashOf(spec));
    assertEquals((await files(dir)).length, 5);
  });
});

Deno.test("P2: the written object itself must hash to the agreed hash, with no field left out", async () => {
  await withTempDir(async (dir) => {
    // Hashing with version left out would match; the file would not.
    const content = { version: 3, ...contentV3() };
    useCapture([request({
      specifications: [{ version: 3, status: "agreed", content }],
    })]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "failed");
    assertStringIncludes(item.reason!, HASH_V3);
    assertStringIncludes(item.reason!, await hashOf(content));
    assertEquals(await files(dir), []);
  });
});

Deno.test("P2: a spec with its own format and specification fields is hashed as it is", async () => {
  await withTempDir(async (dir) => {
    const content: Record<string, unknown> = {
      ...contentV3(),
      format: "a field of the spec",
      specification: { note: "also a field" },
    };
    const hash = await hashOf(content);
    useCapture([request({
      specifications: [{ version: 3, status: "agreed", content }],
      agreements: [{ specVersion: 3, agreedAt: AGREED_AT, specHash: hash }],
    })]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "written");
    assertEquals(
      JSON.parse(await Deno.readTextFile(`${dir}${SPEC_PATH}`)),
      content,
    );
  });
});

Deno.test("P2: an unagreed request naming a version it doesn't have is not agreed", async () => {
  await withTempDir(async (dir) => {
    useCapture([request({
      status: "draft",
      specifications: [{
        version: 1,
        status: "proposed",
        content: contentV3(),
      }],
      agreements: [],
    })]);
    const [item] = await behaviour.export({
      numbers: [140],
      version: 9,
      folder: dir,
    });
    assertEquals(item.answer, "not agreed");
    assertEquals(await files(dir), []);
  });
});

const FS_CALLS = [
  "realPath",
  "lstat",
  "stat",
  "readTextFile",
  "writeTextFile",
  "open",
  "link",
  "rename",
  "remove",
  "mkdir",
] as const;

Deno.test("P1: swapping the folder, or one above it, for a link before any file operation never writes outside", async () => {
  const real = Object.fromEntries(FS_CALLS.map((k) => [k, Deno[k]])) as {
    [K in (typeof FS_CALLS)[number]]: (typeof Deno)[K];
  };
  for (const which of [`spec/requests/${ID}`, "spec"]) {
    for (let n = 1;; n++) {
      let seen = 0;
      let swapped = false;
      await withTempDir(async (outer) => {
        const folder = `${outer}/repo`;
        const elsewhere = `${outer}/elsewhere`;
        await real.mkdir(folder);
        await real.mkdir(elsewhere);
        const swap = async () => {
          const at = `${folder}/${which}`;
          try {
            await real.rename(at, `${at}.moved`);
          } catch (error) {
            if (!(error instanceof Deno.errors.NotFound)) throw error;
          }
          await Deno.symlink(elsewhere, at);
        };
        const stubs = FS_CALLS.map((k) =>
          stub(
            Deno,
            k,
            // deno-lint-ignore no-explicit-any
            (async (...args: any[]) => {
              if (String(args[0]).includes(`${folder}/spec`) && ++seen === n) {
                swapped = true;
                await swap();
              }
              // deno-lint-ignore no-explicit-any
              return await (real[k] as any)(...args);
              // deno-lint-ignore no-explicit-any
            }) as any,
          )
        );
        try {
          useCapture([request()]);
          const [item] = await behaviour.export({ numbers: [140], folder });
          assert(
            item.answer === "written" || item.answer === "failed",
            `swap ${which} at ${n}: ${item.answer}`,
          );
        } finally {
          stubs.forEach((s) => s.restore());
        }
        assertEquals(await files(elsewhere), [], `swap ${which} at call ${n}`);
      });
      if (!swapped) break;
    }
  }
});

Deno.test("P1: a folder swapped for a link while a file is being linked into it is caught and the file taken back", async () => {
  await withTempDir(async (outer) => {
    const folder = `${outer}/repo`;
    const elsewhere = `${outer}/elsewhere`;
    await Deno.mkdir(folder);
    await Deno.mkdir(elsewhere);
    const link = Deno.link;
    let swapped = false;
    // Models the swap landing inside the link call: the source is found in
    // the checked folder, the new name in the swapped one.
    using _ = stub(Deno, "link", async (from, to) => {
      if (swapped) return await link(from, to);
      swapped = true;
      const at = `${folder}/spec/requests/${ID}`;
      await Deno.rename(at, `${at}.moved`);
      await Deno.symlink(elsewhere, at);
      return await link(String(from).replace(at, `${at}.moved`), to);
    });
    useCapture([request()]);
    const [item] = await behaviour.export({ numbers: [140], folder });
    assert(swapped);
    assertEquals(item.answer, "failed");
    assertStringIncludes(item.reason!, "outside");
    assertEquals(await files(elsewhere), []);
  });
});

// --- Y579: shared fixes after the converge round on 26b6904 -------------------

const LOCK_PATH = `/spec/requests/${ID}/export.lock`;

Deno.test("P1-2: a run that finds another holding the request's lock fails, and the pair stays whole", async () => {
  await withTempDir(async (dir) => {
    // The reviewer's schedule: A pauses right after linking the spec, B runs
    // to the end with a different title, then A resumes.
    const link = Deno.link;
    let b: Awaited<ReturnType<typeof behaviour.export>> | undefined;
    using _ = stub(Deno, "link", async (from, to) => {
      await link(from, to);
      if (b === undefined && String(to).endsWith(".v3.json")) {
        useCapture([request({ title: "Title B" })]);
        b = await behaviour.export({ numbers: [140], folder: dir });
      }
    });
    useCapture([request({ title: "Title A" })]);
    const [a] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(a.answer, "written");
    assertEquals(b![0].answer, "failed");
    assertStringIncludes(b![0].reason!, `${dir}${LOCK_PATH}`);
    const spec = JSON.parse(await Deno.readTextFile(`${dir}${SPEC_PATH}`));
    const prov = JSON.parse(await Deno.readTextFile(`${dir}${PROV_PATH}`));
    assertEquals(prov.title, "Title A");
    assertEquals(prov.specHash, await hashOf(spec));
    // The lock is gone once A is done.
    assertEquals((await files(dir)).length, 5);
  });
});

Deno.test("P1-2: a lock left by a stopped run is reported and never broken", async () => {
  await withTempDir(async (dir) => {
    await Deno.mkdir(`${dir}/spec/requests/${ID}`, { recursive: true });
    await Deno.writeTextFile(`${dir}${LOCK_PATH}`, "");
    useCapture([request()]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "failed");
    assertStringIncludes(item.reason!, `${dir}${LOCK_PATH}`);
    assertEquals(await files(dir), [
      "/spec/",
      "/spec/requests/",
      `/spec/requests/${ID}/`,
      LOCK_PATH,
    ]);
  });
});

Deno.test("P1-2: a spec that a provenance record already there points to is never taken back", async () => {
  await withTempDir(async (dir) => {
    const link = Deno.link;
    // Someone else puts a provenance record for the same spec in place just
    // before this run links its own.
    using _ = stub(Deno, "link", async (from, to) => {
      if (String(to).endsWith(".provenance.json")) {
        await Deno.writeTextFile(
          String(to),
          JSON.stringify({ requestId: ID, version: 3, specHash: HASH_V3 }),
        );
      }
      await link(from, to);
    });
    useCapture([request()]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "failed");
    assert((await files(dir)).includes(SPEC_PATH), "the spec was taken back");
    assertEquals(
      await hashOf(JSON.parse(await Deno.readTextFile(`${dir}${SPEC_PATH}`))),
      HASH_V3,
    );
  });
});

Deno.test("P1-2: a spec is still taken back when the provenance record there names another hash", async () => {
  await withTempDir(async (dir) => {
    const link = Deno.link;
    const other = JSON.stringify({ specHash: "0".repeat(64) });
    using _ = stub(Deno, "link", async (from, to) => {
      if (String(to).endsWith(".provenance.json")) {
        await Deno.writeTextFile(String(to), other);
      }
      await link(from, to);
    });
    useCapture([request()]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "failed");
    assertEquals(await files(dir), [
      "/spec/",
      "/spec/requests/",
      `/spec/requests/${ID}/`,
      PROV_PATH,
    ]);
    assertEquals(await Deno.readTextFile(`${dir}${PROV_PATH}`), other);
  });
});

Deno.test("P1-4: a title holding one of the request's own participant names fails without repeating it", async () => {
  for (
    const title of [
      "Install the CLI pat example asked for",
      "Robin Sample's CLI",
    ]
  ) {
    await withTempDir(async (dir) => {
      useCapture([request({ title })]);
      const [item] = await behaviour.export({ numbers: [140], folder: dir });
      assertEquals(item.answer, "failed");
      assertStringIncludes(item.reason!, "title");
      const answer = JSON.stringify(item).toLowerCase();
      for (const name of ["pat example", "robin sample"]) {
        assert(!answer.includes(name), `${name} is in the answer`);
      }
      assertEquals(await files(dir), []);
    });
  }
});

Deno.test("P1-4: a participant's email in the title fails even when it doesn't look like an address", async () => {
  await withTempDir(async (dir) => {
    const record = request({ title: "Ask PAT@intranet before installing" });
    record.attributes.participants[0].email = "pat@intranet";
    useCapture([record]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "failed");
    assert(!JSON.stringify(item).toLowerCase().includes("pat@intranet"));
    assertEquals(await files(dir), []);
  });
});

Deno.test("P1-4: an agreed date that isn't an ISO-8601 date-time fails without repeating it", async () => {
  for (
    const agreedAt of [
      "pat@example.com",
      "2026-02-30T00:00:00Z",
      "26 Dec 2026",
      "2026-11-29",
    ]
  ) {
    await withTempDir(async (dir) => {
      useCapture([request({
        agreements: [{ specVersion: 3, agreedAt, specHash: HASH_V3 }],
      })]);
      const [item] = await behaviour.export({ numbers: [140], folder: dir });
      assertEquals(item.answer, "failed", agreedAt);
      assertStringIncludes(item.reason!, "agreed date");
      assert(
        !JSON.stringify(item).includes(agreedAt),
        `${agreedAt} is in the answer`,
      );
      assertEquals(await files(dir), []);
    });
  }
});

Deno.test("P1-4: an agreed date with an offset is copied exactly as Capture holds it", async () => {
  await withTempDir(async (dir) => {
    const agreedAt = "2026-11-29T21:40:57+01:00";
    useCapture([request({
      agreements: [{ specVersion: 3, agreedAt, specHash: HASH_V3 }],
    })]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "written");
    const prov = JSON.parse(await Deno.readTextFile(`${dir}${PROV_PATH}`));
    assertEquals(prov.agreedAt, agreedAt);
  });
});

Deno.test("P2-5: temp files that can't be removed after a good run are named in the answer", async () => {
  await withTempDir(async (dir) => {
    const remove = Deno.remove;
    using _ = stub(
      Deno,
      "remove",
      (path, options) =>
        String(path).endsWith(".tmp")
          ? Promise.reject(new Deno.errors.PermissionDenied("denied"))
          : remove(path, options),
    );
    useCapture([request()]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "written");
    const temps = (await files(dir)).filter((f) => f.endsWith(".tmp"));
    assertEquals(temps.length, 2);
    const left = (item as { left?: string[] }).left;
    assertEquals(left?.map((p) => p.slice(dir.length)).sort(), temps);
    assertStringIncludes(item.line, "could not be removed");
  });
});

Deno.test("P2-5: a temp file whose stat fails after open is removed, or named when it can't be", async () => {
  for (const denyRemove of [false, true]) {
    await withTempDir(async (dir) => {
      const open = Deno.open;
      const remove = Deno.remove;
      let seen: string | undefined;
      using _o = stub(Deno, "open", async (path, options) => {
        const file = await open(path, options);
        if (String(path).endsWith(".tmp") && seen === undefined) {
          seen = String(path);
          file.stat = () => Promise.reject(new Error("stat failed"));
        }
        return file;
      });
      using _r = stub(
        Deno,
        "remove",
        (path, options) =>
          denyRemove && String(path).endsWith(".tmp")
            ? Promise.reject(new Deno.errors.PermissionDenied("denied"))
            : remove(path, options),
      );
      useCapture([request()]);
      const [item] = await behaviour.export({ numbers: [140], folder: dir });
      assertEquals(item.answer, "failed");
      assertStringIncludes(item.reason!, "stat failed");
      const temps = (await files(dir)).filter((f) => f.endsWith(".tmp"));
      if (denyRemove) {
        assertEquals(temps, [seen!.slice(dir.length)]);
        assertStringIncludes(item.reason!, seen!);
      } else {
        assertEquals(await files(dir), []);
      }
    });
  }
});

Deno.test("P3: a folder whose filesystem has no hard links fails with a clear reason and writes nothing", async () => {
  await withTempDir(async (dir) => {
    using _ = stub(
      Deno,
      "link",
      () =>
        Promise.reject(new Deno.errors.NotSupported("operation not supported")),
    );
    useCapture([request()]);
    const [item] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(item.answer, "failed");
    assertStringIncludes(item.reason!, "hard links");
    assertEquals(await files(dir), []);
  });
});

// --- Several requests, versions and failures ----------------------------------

Deno.test("several requests each get an answer, and one failing doesn't stop the others", async () => {
  await withTempDir(async (dir) => {
    const other = "0b1c2d3e-0000-4000-8000-000000000141";
    useCapture([
      request(),
      request({ id: other, number: 141, status: "draft", agreements: [] }),
    ]);
    const items = await behaviour.export({
      numbers: [999, 141, 140],
      folder: dir,
    });
    assertEquals(items.map((i) => [i.number, i.answer]), [
      [999, "failed"],
      [141, "not agreed"],
      [140, "written"],
    ]);
    assertStringIncludes(items[0].reason!, "#999");
  });
});

Deno.test("T775 scope: the latest agreed version is the default and a named one is used when given", async () => {
  await withTempDir(async (dir) => {
    const v2 = contentV3();
    v2.desiredOutcome = "An earlier outcome.";
    useCapture([request({
      specifications: [
        { version: 2, status: "superseded", content: v2 },
        { version: 3, status: "agreed", content: contentV3() },
      ],
      agreements: [
        { specVersion: 3, agreedAt: AGREED_AT, specHash: HASH_V3 },
        {
          specVersion: 2,
          agreedAt: "2026-11-20T10:00:00.000Z",
          specHash: await hashOf(v2),
        },
      ],
    })]);
    const [latest] = await behaviour.export({ numbers: [140], folder: dir });
    assertEquals(latest.version, 3);
    const [named] = await behaviour.export({
      numbers: [140],
      version: 2,
      folder: dir,
    });
    assertEquals(named.answer, "written");
    assertEquals(named.version, 2);
    const prov = JSON.parse(
      await Deno.readTextFile(
        `${dir}/spec/requests/${ID}/outcome-spec.v2.provenance.json`,
      ),
    );
    assertEquals(prov.agreedAt, "2026-11-20T10:00:00.000Z");
    const [missing] = await behaviour.export({
      numbers: [140],
      version: 9,
      folder: dir,
    });
    assertEquals(missing.answer, "failed");
    assertStringIncludes(missing.reason!, "version 9");
  });
});

// --- AC6 ---------------------------------------------------------------------

Deno.test("AC6: nothing is written outside the given folder", async () => {
  await withTempDir(async (outer) => {
    const folder = `${outer}/repo`;
    await Deno.mkdir(folder);
    useCapture([request()]);
    await behaviour.export({ numbers: [140], folder });
    assertEquals(
      (await files(outer)).filter((f) => !f.startsWith("/repo")),
      [],
    );
  });
});

Deno.test("AC6: a request id that would climb out of the folder fails and writes nothing", async () => {
  await withTempDir(async (outer) => {
    const folder = `${outer}/repo`;
    await Deno.mkdir(folder);
    useCapture([request({ id: "../../escape" })]);
    const [item] = await behaviour.export({ numbers: [140], folder });
    assertEquals(item.answer, "failed");
    assertEquals(await files(outer), ["/repo/"]);
  });
});

Deno.test("AC6: a symlink that leads out of the folder fails and writes nothing there", async () => {
  await withTempDir(async (outer) => {
    const folder = `${outer}/repo`;
    const elsewhere = `${outer}/elsewhere`;
    await Deno.mkdir(folder);
    await Deno.mkdir(elsewhere);
    await Deno.symlink(elsewhere, `${folder}/spec`);
    useCapture([request()]);
    const [item] = await behaviour.export({ numbers: [140], folder });
    assertEquals(item.answer, "failed");
    assertStringIncludes(item.reason!, "outside");
    assertEquals(await files(elsewhere), []);
  });
});

Deno.test("a folder that doesn't exist stops the run and stores nothing", async () => {
  await withTempDir(async (outer) => {
    const writes: unknown[] = [];
    const folder = `${outer}/absent`;
    const error = await assertRejects(() =>
      model.methods.export.execute({ numbers: [140], folder }, {
        globalArgs: { specDirs: "x" },
        readModelData: () => Promise.resolve([request()]),
        writeResource: (_s: string, name: string, data) => {
          writes.push(data);
          return Promise.resolve({ name });
        },
      })
    );
    assertStringIncludes((error as Error).message, folder);
    assertEquals(writes, []);
    assertEquals(await files(outer), []);
  });
});

// --- Wiring --------------------------------------------------------------------

Deno.test("export writes one export resource with its arguments", async () => {
  using exportStub = stub(behaviour, "export", () => Promise.resolve([]));
  const writes: Array<{ spec: string; data: Record<string, unknown> }> = [];
  const args = { numbers: [140], folder: "/x" };
  await model.methods.export.execute(args, {
    globalArgs: { specDirs: "x" },
    writeResource: (spec: string, name: string, data) => {
      writes.push({ spec, data });
      return Promise.resolve({ name });
    },
  });
  assertSpyCallArgs(exportStub, 0, [args]);
  assertEquals(writes.map((w) => w.spec), ["export"]);
  assertEquals(writes[0].data.args, args);
  assertEquals(ExportResultSchema.safeParse(writes[0].data).success, true);
});

Deno.test("the model version is bumped for export with an upgrade that keeps every setting", async () => {
  assertEquals(model.version, "2026.12.26.2");
  const manifest = await Deno.readTextFile(
    new URL("../../manifest.yaml", HERE),
  );
  assertStringIncludes(manifest, `\nversion: "${model.version}"\n`);
  const last = model.upgrades.at(-1)!;
  assertEquals(last.toVersion, model.version);
  const old = { specDirs: "/a" };
  assertEquals(last.upgradeAttributes(old), old);
});
