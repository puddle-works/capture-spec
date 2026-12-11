/**
 * Tests for @puddleworks/capture-spec.
 *
 * Run with the "Test it" command in README.md.
 *
 * @module
 */
import { assertEquals } from "jsr:@std/assert@1.0.19";
import { assertSpyCallArgs, stub } from "jsr:@std/testing@1.0.21/mock";
import {
  behaviour,
  type GlobalArgs,
  GlobalArgsSchema,
  model,
  ResultSchema,
  RunArgsSchema,
} from "./capture_spec.ts";

/** Values for the required inputs. */
const REQUIRED = { number: 2 };

/**
 * Placeholders that only need to pass the schema: these tests stub `run`.
 * Tests of the real behaviour call `run` with working settings of their own.
 */
const SETTINGS: GlobalArgs = { specDirs: "example" };

Deno.test("model type matches the app spec", () => {
  assertEquals(model.type, "@puddleworks/capture-spec");
});

Deno.test("run arguments are exactly the specification inputs", () => {
  assertEquals(Object.keys(RunArgsSchema.shape).sort(), ["number"]);
});

Deno.test("run arguments apply the specification defaults", () => {
  assertEquals(RunArgsSchema.parse(REQUIRED), { ...REQUIRED });
});

Deno.test("run arguments require number", () => {
  assertEquals(
    RunArgsSchema.safeParse({ ...REQUIRED, number: undefined }).success,
    false,
  );
});

Deno.test("run arguments reject values of the wrong type", () => {
  const wrong: Array<[string, unknown]> = [
    ["number", 1.5],
  ];
  for (const [name, value] of wrong) {
    assertEquals(
      RunArgsSchema.safeParse({ ...REQUIRED, [name]: value }).success,
      false,
      name,
    );
  }
});

Deno.test("every setting must be set", () => {
  assertEquals(GlobalArgsSchema.safeParse({}).success, false);
  assertEquals(GlobalArgsSchema.safeParse(SETTINGS).success, true);
});

Deno.test("run writes one result resource with the arguments it ran with", async () => {
  using runStub = stub(behaviour, "run", () => Promise.resolve([]));
  const args = RunArgsSchema.parse(REQUIRED);
  const writes: Array<{ specName: string; data: Record<string, unknown> }> = [];
  const out = await model.methods.run.execute(args, {
    globalArgs: SETTINGS,
    writeResource: (specName, name, data) => {
      writes.push({ specName, data });
      return Promise.resolve({ name });
    },
  });
  assertEquals(out.dataHandles.length, 1);
  assertSpyCallArgs(runStub, 0, [args, SETTINGS]);
  assertEquals(writes.length, 1);
  assertEquals(writes[0].specName, "result");
  assertEquals(writes[0].data.args, args);
  assertEquals(ResultSchema.safeParse(writes[0].data).success, true);
});

// --- Behaviour tests: the real run against fake Capture data and temp folders ---

import { assert, assertStringIncludes } from "jsr:@std/assert@1.0.19";

type Item = {
  kind: string;
  line: string;
  status?: string;
};

const HERE = new URL("./", import.meta.url);
const AGREED_140 = JSON.parse(
  await Deno.readTextFile(new URL("testdata/spec140.json", HERE)),
);
const REQUEST_140 = {
  name: "request-377b1276-cf00-4f5f-a59f-99a588961f57",
  attributes: {
    id: "377b1276-cf00-4f5f-a59f-99a588961f57",
    number: 140,
    title: "Install a pinned CLI with verification",
    status: "building",
  },
};
const SPEC_140 = {
  name: "outcome-spec-377b1276-cf00-4f5f-a59f-99a588961f57",
  attributes: AGREED_140,
};

type FakeRecord = { name: string; attributes: unknown };

function fakeCapture(records: {
  request?: FakeRecord[];
  outcomeSpec?: FakeRecord[];
}) {
  const calls: Array<[string, string | undefined]> = [];
  const read = (model: string, spec?: string) => {
    calls.push([model, spec]);
    if (spec === "request") return Promise.resolve(records.request ?? []);
    if (spec === "outcomeSpec") {
      return Promise.resolve(records.outcomeSpec ?? []);
    }
    return Promise.resolve([]);
  };
  return { read, calls };
}

async function withTempDir(fn: (dir: string) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: "capture-spec-test-" });
  try {
    await fn(dir);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

async function writeCopy(dir: string, number: number, doc: unknown) {
  const path = `${dir}/${number}.outcome-spec.json`;
  await Deno.writeTextFile(path, JSON.stringify(doc));
  return path;
}

const settings = (dir: string): GlobalArgs => ({ specDirs: dir });

Deno.test("AC1: a matching copy reports the agreed version, hash, agreement and the match", async () => {
  await withTempDir(async (dir) => {
    const fake = fakeCapture({
      request: [REQUEST_140],
      outcomeSpec: [SPEC_140],
    });
    behaviour.useReader(fake.read);
    await writeCopy(dir, 140, {
      specification: AGREED_140.specification,
    });
    const items =
      (await behaviour.run({ number: 140 }, settings(dir))) as Item[];
    assert(items.length === 2, `expected 2 items, got ${items.length}`);
    assertStringIncludes(items[0].line, "version 3");
    assertStringIncludes(
      items[0].line,
      "74a0dda1ea09aa5a00e58862f53f27d17f7171119058eea8984dd952c8f9933b",
    );
    assertStringIncludes(items[0].line, "Mark Ellens");
    assertStringIncludes(items[0].line, AGREED_140.agreement.agreedAt);
    assertStringIncludes(items[1].line, `${dir}/140.outcome-spec.json`);
    assertStringIncludes(items[1].line, "matches");
    assertEquals(fake.calls, [["capture", "request"], [
      "capture",
      "outcomeSpec",
    ]]);
  });
});

Deno.test("AC2: a copy at an older version is different, naming both versions", async () => {
  await withTempDir(async (dir) => {
    const fake = fakeCapture({
      request: [REQUEST_140],
      outcomeSpec: [SPEC_140],
    });
    behaviour.useReader(fake.read);
    const older = structuredClone(AGREED_140.specification);
    older.version = 2;
    older.desiredOutcome = `${older.desiredOutcome} Changed since.`;
    await writeCopy(dir, 140, { specification: older });
    const items =
      (await behaviour.run({ number: 140 }, settings(dir))) as Item[];
    assertStringIncludes(items[1].line, "different");
    assertStringIncludes(items[1].line, "copy version 2");
    assertStringIncludes(items[1].line, "agreed version 3");
  });
});

Deno.test("AC3: a request with no agreed spec gives no items, and the recipe empty is agreed", async () => {
  await withTempDir(async (dir) => {
    const fake = fakeCapture({ request: [REQUEST_140] });
    behaviour.useReader(fake.read);
    const items = behaviour.run({ number: 140 }, settings(dir));
    assertEquals(await items, []);
  });
  const yaml = await Deno.readTextFile(
    new URL("../../workflows/workflow-capture-spec-recipe.yaml", HERE),
  );
  const tagLine = yaml.split("\n").find((line) =>
    line.startsWith("  puddlerouterRecipe:")
  );
  assert(tagLine, "the recipe workflow has no puddlerouterRecipe tag");
  const raw = tagLine.slice(tagLine.indexOf("'") + 1, tagLine.lastIndexOf("'"));
  const tag = JSON.parse(raw);
  assertEquals(tag.empty, "That request has no agreed spec.");
  assertEquals(tag.each.line, "{line}");
  assertEquals(tag.template, "{lines}");
});

Deno.test("AC4: a missing copy is reported missing, not as an error", async () => {
  await withTempDir(async (dir) => {
    const fake = fakeCapture({
      request: [REQUEST_140],
      outcomeSpec: [SPEC_140],
    });
    behaviour.useReader(fake.read);
    const items =
      (await behaviour.run({ number: 140 }, settings(dir))) as Item[];
    assert(items.length === 2, `expected 2 items, got ${items.length}`);
    assertStringIncludes(items[1].line, "missing");
  });
});

Deno.test("AC5: a run changes no file and no Capture record", async () => {
  await withTempDir(async (dir) => {
    const fake = fakeCapture({
      request: [REQUEST_140],
      outcomeSpec: [SPEC_140],
    });
    behaviour.useReader(fake.read);
    const path = await writeCopy(dir, 140, {
      specification: AGREED_140.specification,
    });
    const beforeCopy = await Deno.readTextFile(path);
    const beforeCapture = JSON.stringify([REQUEST_140, SPEC_140]);
    await behaviour.run({ number: 140 }, settings(dir));
    assertEquals(await Deno.readTextFile(path), beforeCopy);
    assertEquals(JSON.stringify([REQUEST_140, SPEC_140]), beforeCapture);
    const names = [...Deno.readDirSync(dir)].map((entry) => entry.name).sort();
    assertEquals(names, ["140.outcome-spec.json"]);
    assertEquals(fake.calls, [["capture", "request"], [
      "capture",
      "outcomeSpec",
    ]]);
  });
});

Deno.test("an unknown request number gives no items", async () => {
  await withTempDir(async (dir) => {
    const fake = fakeCapture({
      request: [REQUEST_140],
      outcomeSpec: [SPEC_140],
    });
    behaviour.useReader(fake.read);
    assertEquals(await behaviour.run({ number: 999 }, settings(dir)), []);
  });
});

Deno.test("the agreement line carries the request's status", async () => {
  await withTempDir(async (dir) => {
    const fake = fakeCapture({
      request: [REQUEST_140],
      outcomeSpec: [SPEC_140],
    });
    behaviour.useReader(fake.read);
    const items =
      (await behaviour.run({ number: 140 }, settings(dir))) as Item[];
    assertEquals(items[0].status, "building");
    assertStringIncludes(items[0].line, "status: building");
  });
});

Deno.test("a copy that cannot be parsed is reported unreadable, with the agreement intact", async () => {
  await withTempDir(async (dir) => {
    const fake = fakeCapture({
      request: [REQUEST_140],
      outcomeSpec: [SPEC_140],
    });
    behaviour.useReader(fake.read);
    await Deno.writeTextFile(`${dir}/140.outcome-spec.json`, "{");
    const items =
      (await behaviour.run({ number: 140 }, settings(dir))) as Item[];
    assert(items.length === 2, `expected 2 items, got ${items.length}`);
    assertStringIncludes(items[0].line, "version 3");
    assertStringIncludes(items[1].line, "unreadable");
  });
});

Deno.test("the agreed version with different content says the content differs, not the version", async () => {
  await withTempDir(async (dir) => {
    const fake = fakeCapture({
      request: [REQUEST_140],
      outcomeSpec: [SPEC_140],
    });
    behaviour.useReader(fake.read);
    const edited = structuredClone(AGREED_140.specification);
    edited.desiredOutcome = `${edited.desiredOutcome} Edited by hand.`;
    await writeCopy(dir, 140, { specification: edited });
    const items =
      (await behaviour.run({ number: 140 }, settings(dir))) as Item[];
    assertStringIncludes(items[1].line, "different");
    assertStringIncludes(
      items[1].line,
      "content does not match the agreed hash",
    );
  });
});

Deno.test("several configured folders each get a line", async () => {
  await withTempDir(async (first) => {
    await withTempDir(async (second) => {
      const fake = fakeCapture({
        request: [REQUEST_140],
        outcomeSpec: [SPEC_140],
      });
      behaviour.useReader(fake.read);
      await writeCopy(first, 140, { specification: AGREED_140.specification });
      const items = (await behaviour.run(
        { number: 140 },
        settings(`${first}, ${second}`),
      )) as Item[];
      assertEquals(items.length, 3);
      assertStringIncludes(items[1].line, "matches");
      assertStringIncludes(items[2].line, "missing");
    });
  });
});

Deno.test("a leading ~ in a folder expands to HOME", async () => {
  const home = Deno.env.get("HOME");
  const dir = await Deno.makeTempDir({ prefix: "capture-spec-home-" });
  Deno.env.set("HOME", dir);
  try {
    const fake = fakeCapture({
      request: [REQUEST_140],
      outcomeSpec: [SPEC_140],
    });
    behaviour.useReader(fake.read);
    await writeCopy(dir, 140, { specification: AGREED_140.specification });
    const items =
      (await behaviour.run({ number: 140 }, settings("~"))) as Item[];
    assertStringIncludes(items[1].line, `${dir}/140.outcome-spec.json`);
    assertStringIncludes(items[1].line, "matches");
  } finally {
    Deno.env.set("HOME", home ?? "");
    await Deno.remove(dir, { recursive: true });
  }
});
