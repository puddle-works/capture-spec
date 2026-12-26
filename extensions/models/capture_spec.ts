/**
 * @puddleworks/capture-spec — Look up and verify Capture outcome specs
 *
 * Answer a Capture request number with its agreed specification version and hash, who agreed it and when, and whether each configured copy of the spec still matches.
 *
 * Output: The agreed spec version and hash, who agreed it and when, and one line per configured folder: the copy matches, differs (naming its version) or is missing.
 *
 * Out of scope:
 * - Copying or updating spec files
 * - Changing any request or agreement
 * - Cloning repos to find copies
 *
 * Built by puddleworks-factory from the app spec `capture-spec`.
 *
 * @module
 */
import { z } from "npm:zod@4";

/** Settings fixed once per model instance by the builder, not the person running it. */
export const GlobalArgsSchema = z.object({
  specDirs: z.string().min(1).describe(
    "Comma-separated folders holding <number>.outcome-spec.json copies; default ~/dev/builder-workbench/specs",
  ),
});
/** The settings, as the run method receives them. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** Arguments for `run` — one per specification input. */
export const RunArgsSchema = z.object({
  number: z.number().int().describe("The Capture request number to check."),
});
/** The inputs of one run. */
export type RunArgs = z.infer<typeof RunArgsSchema>;

/** How one configured folder's copy compares with the agreed spec. */
export const CopyStatusSchema = z.enum([
  "matching",
  "different",
  "missing",
  "unreadable",
]);
/** How one configured folder's copy compares with the agreed spec. */
export type CopyStatus = z.infer<typeof CopyStatusSchema>;

/** One line of the answer: the agreement itself, or one copy of it. */
export const ItemSchema = z.object({
  kind: z.enum(["agreement", "copy"]),
  line: z.string(),
  number: z.number().int(),
  status: z.string().optional(),
  version: z.number().int().optional(),
  specHash: z.string().optional(),
  agreedBy: z.string().optional(),
  agreedAt: z.string().optional(),
  folder: z.string().optional(),
  path: z.string().optional(),
  copyVersion: z.number().int().nullable().optional(),
  copyStatus: CopyStatusSchema.optional(),
});
/** One line of the answer: the agreement itself, or one copy of it. */
export type Item = z.infer<typeof ItemSchema>;

/**
 * One run's result. The agreed spec version and hash, who agreed it and when, and one line per configured folder: the copy matches, differs (naming its version) or is missing.
 */
export const ResultSchema = z.object({
  args: RunArgsSchema,
  items: z.array(ItemSchema),
  ranAt: z.iso.datetime(),
});
/** One run's result, as written to the result resource. */
export type Result = z.infer<typeof ResultSchema>;

/** One record as the context's `readModelData` returns it. */
export interface DataRecordLike {
  name: string;
  attributes: unknown;
}

/** Reads another behavior's data by name. */
export type ReadData = (
  modelName: string,
  specName?: string,
) => Promise<DataRecordLike[]>;

/** Capture's model instance and the two resources read from it. */
const CAPTURE = "capture";
const REQUEST_SPEC = "request";
const OUTCOME_SPEC_SPEC = "outcomeSpec";

let readData: ReadData = () => Promise.resolve([]);

/** Give the behaviour its reader. The run method sets the model context's reader. */
export function useReader(reader: ReadData): void {
  readData = reader;
}

interface RequestLike {
  id?: unknown;
  number?: unknown;
  status?: unknown;
}

interface OutcomeSpecLike {
  specification?: { version?: unknown; [key: string]: unknown };
  agreement?: {
    specHash?: unknown;
    agreedBy?: { name?: unknown };
    agreedAt?: unknown;
  };
}

/** The text whose SHA-256 is an agreement's specHash: content without version or changeSummary. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(source).sort().map((key) => [key, sortKeys(source[key])]),
    );
  }
  return value;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** A copy's specHash, computed the way Capture computes an agreement's. */
async function specHash(
  specification: Record<string, unknown>,
): Promise<string> {
  const content: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(specification)) {
    if (key !== "version" && key !== "changeSummary") content[key] = value;
  }
  return await sha256Hex(canonicalJson(content));
}

/** The configured folders, trimmed and with a leading ~ expanded from HOME. */
function folders(specDirs: string): string[] {
  return specDirs.split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) =>
      part.startsWith("~")
        ? `${Deno.env.get("HOME") ?? ""}${part.slice(1)}`
        : part
    );
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One copy's comparison, and the line that says it. */
async function copyItem(
  number: number,
  folder: string,
  path: string,
  agreedVersion: number,
  agreedHash: string,
): Promise<Item> {
  const base = { kind: "copy" as const, number, folder, path };
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      return {
        ...base,
        copyVersion: null,
        copyStatus: "missing",
        line: `${path}: missing.`,
      };
    }
    return {
      ...base,
      copyVersion: null,
      copyStatus: "unreadable",
      line: `${path}: unreadable (${reason(error)}).`,
    };
  }
  let parsed: { specification?: unknown } | undefined;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      ...base,
      copyVersion: null,
      copyStatus: "unreadable",
      line: `${path}: unreadable (${reason(error)}).`,
    };
  }
  const specification = parsed?.specification;
  if (!specification || typeof specification !== "object") {
    return {
      ...base,
      copyVersion: null,
      copyStatus: "unreadable",
      line: `${path}: unreadable (no specification).`,
    };
  }
  const spec = specification as Record<string, unknown>;
  const copyVersion = typeof spec.version === "number" ? spec.version : null;
  const hash = await specHash(spec);
  if (copyVersion === agreedVersion && hash === agreedHash) {
    return {
      ...base,
      copyVersion,
      copyStatus: "matching",
      line: `${path}: matches (version ${copyVersion}).`,
    };
  }
  if (copyVersion !== agreedVersion) {
    return {
      ...base,
      copyVersion,
      copyStatus: "different",
      line: `${path}: different (copy version ${
        copyVersion ?? "unknown"
      }, agreed version ${agreedVersion}).`,
    };
  }
  return {
    ...base,
    copyVersion,
    copyStatus: "different",
    line:
      `${path}: different (content does not match the agreed hash at version ${agreedVersion}).`,
  };
}

/**
 * Answer a Capture request number with its agreed specification version and hash, who agreed it and when, and whether each configured copy of the spec still matches.
 */
export async function run(
  args: RunArgs,
  settings: GlobalArgs,
): Promise<Item[]> {
  const requests = await readData(CAPTURE, REQUEST_SPEC);
  const request = requests
    .map((record) => record.attributes as RequestLike | null)
    .find((candidate) =>
      !!candidate && candidate.number === args.number &&
      typeof candidate.id === "string"
    );
  if (!request || typeof request.id !== "string") return [];
  const specs = await readData(CAPTURE, OUTCOME_SPEC_SPEC);
  const record = specs.find((item) =>
    item.name === `outcome-spec-${request.id}`
  );
  const document = record?.attributes as OutcomeSpecLike | undefined;
  const specification = document?.specification;
  const agreement = document?.agreement;
  if (
    !specification || typeof specification.version !== "number" || !agreement ||
    typeof agreement.specHash !== "string"
  ) {
    return [];
  }
  const agreedVersion = specification.version;
  const agreedHash = agreement.specHash;
  const status = typeof request.status === "string"
    ? request.status
    : undefined;
  const agreedBy = typeof agreement.agreedBy?.name === "string"
    ? agreement.agreedBy.name
    : "";
  const agreedAt = typeof agreement.agreedAt === "string"
    ? agreement.agreedAt
    : "";
  const items: Item[] = [{
    kind: "agreement",
    number: args.number,
    ...(status === undefined ? {} : { status }),
    version: agreedVersion,
    specHash: agreedHash,
    agreedBy,
    agreedAt,
    line:
      `#${args.number} is at agreed version ${agreedVersion}, hash ${agreedHash}, agreed by ${agreedBy} on ${agreedAt}${
        status === undefined ? "" : `, status: ${status}`
      }.`,
  }];
  for (const folder of folders(settings.specDirs)) {
    const path = `${
      folder.replace(/\/+$/, "")
    }/${args.number}.outcome-spec.json`;
    items.push(
      await copyItem(args.number, folder, path, agreedVersion, agreedHash),
    );
  }
  return items;
}

// --- verify and diff (Capture request #762) --------------------------------

/** Arguments for `verify`: one request, its version, and optionally a file. */
export const VerifyArgsSchema = z.object({
  number: z.number().int().describe("The Capture request number to check."),
  version: z.number().int().optional().describe(
    "The spec version to check; default the latest agreed version.",
  ),
  file: z.string().min(1).optional().describe(
    "A spec file to hash instead of the Capture record: a bare specification or an outcome-spec/v1 document.",
  ),
});
/** The inputs of one verify run. */
export type VerifyArgs = z.infer<typeof VerifyArgsSchema>;

/** A full commit ID: 40 (SHA-1) or 64 (SHA-256) lowercase hex digits. */
const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Arguments for `diff`: one request, and a copy of its spec in a repo at a commit. */
export const DiffArgsSchema = z.object({
  number: z.number().int().describe("The Capture request number to compare."),
  version: z.number().int().optional().describe(
    "The agreed spec version to compare with; default the latest agreed version.",
  ),
  repo: z.string().min(1).describe("The git repository that holds the copy."),
  commit: z.string().regex(FULL_COMMIT, "Give a full commit ID.").describe(
    "The full commit ID to read the copy at.",
  ),
  path: z.string().min(1).describe(
    "The copy's path in the repository: a bare specification or an outcome-spec/v1 document.",
  ),
});
/** The inputs of one diff run. */
export type DiffArgs = z.infer<typeof DiffArgsSchema>;

/** What a spec check concluded. */
export const VerdictSchema = z.enum([
  "match",
  "mismatch",
  "not agreed",
  "unreadable",
]);

/** The one line verify answers: hashes, version and where the content came from. */
export const VerdictItemSchema = z.object({
  verdict: VerdictSchema,
  line: z.string(),
  number: z.number().int(),
  version: z.number().int().optional(),
  status: z.string().optional(),
  source: z.string(),
  storedHash: z.string().optional(),
  computedHash: z.string().optional(),
  reason: z.string().optional(),
});
/** The one line verify answers. */
export type VerdictItem = z.infer<typeof VerdictItemSchema>;

/** One line of a diff: a differing field, "no differences", or why there is no diff. */
export const DiffItemSchema = z.object({
  kind: z.enum(["field", "same", "not agreed", "unreadable"]),
  line: z.string(),
  number: z.number().int(),
  version: z.number().int().optional(),
  source: z.string(),
  field: z.string().optional(),
  /** The agreed value as JSON text; absent when the agreed spec lacks the field. */
  agreedValue: z.string().optional(),
  /** The copy's value as JSON text; absent when the copy lacks the field. */
  copyValue: z.string().optional(),
  reason: z.string().optional(),
});
/** One line of a diff. */
export type DiffItem = z.infer<typeof DiffItemSchema>;

/** One verify run's result. Holds hashes, versions and paths, never people. */
export const VerifyResultSchema = z.object({
  args: VerifyArgsSchema,
  items: z.array(VerdictItemSchema),
  ranAt: z.iso.datetime(),
});
/** One verify run's result. */
export type VerifyResult = z.infer<typeof VerifyResultSchema>;

/** One diff run's result. Holds field paths and spec text, never people. */
export const DiffResultSchema = z.object({
  args: DiffArgsSchema,
  items: z.array(DiffItemSchema),
  ranAt: z.iso.datetime(),
});
/** One diff run's result. */
export type DiffResult = z.infer<typeof DiffResultSchema>;

interface LiveRequest {
  id?: string;
  title?: string;
  status?: string;
  /** The names and emails of the request's participants. */
  people: string[];
  specifications: Array<{ version: number; content: Record<string, unknown> }>;
  agreements: Array<
    { specVersion: number; specHash: string; agreedAt?: unknown }
  >;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The request's spec versions and agreements from Capture's `request` record. */
async function liveRequest(number: number): Promise<LiveRequest> {
  const records = await readData(CAPTURE, REQUEST_SPEC);
  const found = records
    .map((record) => record.attributes)
    .find((a) => isObject(a) && a.number === number) as
      | Record<string, unknown>
      | undefined;
  if (!found) throw new Error(`Capture has no request #${number}.`);
  const specifications =
    (Array.isArray(found.specifications) ? found.specifications : [])
      .filter((s): s is { version: number; content: Record<string, unknown> } =>
        isObject(s) && Number.isInteger(s.version) && isObject(s.content)
      );
  const agreements = (Array.isArray(found.agreements) ? found.agreements : [])
    .filter((a): a is { specVersion: number; specHash: string } =>
      isObject(a) && Number.isInteger(a.specVersion) &&
      typeof a.specHash === "string"
    );
  const people = (Array.isArray(found.participants) ? found.participants : [])
    .flatMap((p) => isObject(p) ? [p.name, p.email] : [])
    .filter((v): v is string => typeof v === "string" && v.trim() !== "");
  return {
    ...(typeof found.id === "string" ? { id: found.id } : {}),
    ...(typeof found.title === "string" ? { title: found.title } : {}),
    ...(typeof found.status === "string" ? { status: found.status } : {}),
    people,
    specifications,
    agreements,
  };
}

/** The version a run is about, its content, and its agreed hash if agreed. */
interface Target {
  version?: number;
  content?: Record<string, unknown>;
  agreedHash?: string;
}

/**
 * The named version, or else the latest agreed one, or, with none agreed,
 * the latest version there is (so a proposal's hash can be checked).
 */
function target(
  number: number,
  live: LiveRequest,
  version: number | undefined,
): Target {
  const agreedVersions = live.agreements.map((a) => a.specVersion);
  const chosen = version ??
    (agreedVersions.length > 0
      ? Math.max(...agreedVersions)
      : live.specifications.length > 0
      ? Math.max(...live.specifications.map((s) => s.version))
      : undefined);
  if (chosen === undefined) return {};
  const spec = live.specifications.find((s) => s.version === chosen);
  if (!spec) throw new Error(`#${number} has no version ${chosen}.`);
  const agreement = live.agreements.findLast((a) => a.specVersion === chosen);
  return {
    version: chosen,
    content: spec.content,
    ...(agreement ? { agreedHash: agreement.specHash } : {}),
  };
}

/** The spec content a file's text holds: the specification part of an outcome-spec/v1 document, or the whole object. */
function specFromText(text: string): Record<string, unknown> | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A fixed reason: the parser's own message quotes the text around where
    // it stopped, which can be part of someone's name.
    return "not valid JSON";
  }
  if (!isObject(parsed)) return "not a JSON object";
  const spec = Object.hasOwn(parsed, "specification") ||
      Object.hasOwn(parsed, "format")
    ? parsed.specification
    : parsed;
  if (!isObject(spec)) return "no specification";
  return spec;
}

/** Hashed content: the spec without version and changeSummary. */
function hashed(spec: Record<string, unknown>): Record<string, unknown> {
  const content: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(spec)) {
    if (key !== "version" && key !== "changeSummary") content[key] = value;
  }
  return content;
}

/**
 * Recompute a request's spec hash from the live Capture record, or from a
 * file, and compare it with the agreed hash.
 */
export async function verify(args: VerifyArgs): Promise<VerdictItem[]> {
  const { number } = args;
  let fileSpec: Record<string, unknown> | string | undefined;
  if (args.file !== undefined) {
    let text: string;
    try {
      text = await Deno.readTextFile(args.file);
    } catch (error) {
      throw new Error(
        error instanceof Deno.errors.NotFound
          ? `${args.file}: not found.`
          : `${args.file}: ${reason(error)}`,
      );
    }
    fileSpec = specFromText(text);
  }
  const live = await liveRequest(number);
  const t = target(number, live, args.version);
  const source = args.file ?? "the Capture record";
  const base = {
    number,
    source,
    ...(t.version === undefined ? {} : { version: t.version }),
    ...(live.status === undefined ? {} : { status: live.status }),
  };
  const label = t.version === undefined
    ? `#${number}`
    : `#${number} version ${t.version}`;
  if (typeof fileSpec === "string") {
    return [{
      ...base,
      verdict: "unreadable",
      reason: fileSpec,
      line: `${source}: unreadable (${fileSpec}).`,
    }];
  }
  const content = fileSpec ?? t.content;
  const computedHash = content === undefined
    ? undefined
    : await sha256Hex(canonicalJson(hashed(content)));
  if (t.agreedHash === undefined) {
    return [{
      ...base,
      verdict: "not agreed",
      ...(computedHash === undefined ? {} : { computedHash }),
      line: `${label} is not agreed${
        live.status === undefined ? "" : ` (status: ${live.status})`
      }${
        computedHash === undefined
          ? "; it has no spec yet."
          : `; ${source} hashes to ${computedHash}.`
      }`,
    }];
  }
  const storedHash = t.agreedHash;
  if (computedHash === storedHash) {
    return [{
      ...base,
      verdict: "match",
      storedHash,
      computedHash,
      line: `${label}: match, hash ${storedHash} (recomputed from ${source}).`,
    }];
  }
  return [{
    ...base,
    verdict: "mismatch",
    storedHash,
    ...(computedHash === undefined ? {} : { computedHash }),
    line:
      `${label}: mismatch, agreed hash ${storedHash}, recomputed hash ${computedHash} from ${source}.`,
  }];
}

/** How a field is named in a diff: `scope.in[2]`, `acceptanceCriteria[0].text`. */
function fieldPath(parent: string, key: string | number): string {
  if (typeof key === "number") return `${parent}[${key}]`;
  const name = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
    ? key
    : JSON.stringify(key);
  if (name !== key) return `${parent}[${name}]`;
  return parent === "" ? key : `${parent}.${key}`;
}

type Difference = { field: string; agreed?: unknown; copy?: unknown };

/** Every leaf where two values differ, walking objects by key and arrays by position. */
function differences(
  agreed: unknown,
  copy: unknown,
  at: string,
  out: Difference[],
): void {
  const bothArrays = Array.isArray(agreed) && Array.isArray(copy);
  const bothObjects = isObject(agreed) && isObject(copy);
  if (bothArrays) {
    const a = agreed as unknown[];
    const c = copy as unknown[];
    for (let i = 0; i < Math.max(a.length, c.length); i++) {
      if (i >= a.length) out.push({ field: fieldPath(at, i), copy: c[i] });
      else if (i >= c.length) {
        out.push({ field: fieldPath(at, i), agreed: a[i] });
      } else differences(a[i], c[i], fieldPath(at, i), out);
    }
    return;
  }
  if (bothObjects) {
    const a = agreed as Record<string, unknown>;
    const c = copy as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(a), ...Object.keys(c)])].sort();
    for (const key of keys) {
      if (!Object.hasOwn(c, key)) {
        out.push({ field: fieldPath(at, key), agreed: a[key] });
      } else if (!Object.hasOwn(a, key)) {
        out.push({ field: fieldPath(at, key), copy: c[key] });
      } else differences(a[key], c[key], fieldPath(at, key), out);
    }
    return;
  }
  if (canonicalJson(agreed) !== canonicalJson(copy)) {
    out.push({ field: at, agreed, copy });
  }
}

/**
 * Run git read-only in a repository; the output, or why it failed. Only
 * PATH and HOME reach git from the caller's environment, so no GIT_DIR,
 * GIT_WORK_TREE or other git setting can point it at another repository.
 */
async function gitRead(
  repo: string,
  args: string[],
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const home = Deno.env.get("HOME");
  let out: Deno.CommandOutput;
  try {
    out = await new Deno.Command("git", {
      args,
      cwd: repo,
      clearEnv: true,
      env: {
        PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin",
        ...(home === undefined ? {} : { HOME: home }),
      },
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
  } catch (error) {
    return { ok: false, error: reason(error) };
  }
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  return out.success
    ? { ok: true, text: decode(out.stdout) }
    : { ok: false, error: decode(out.stderr).trim() };
}

/**
 * Refuse a folder that isn't a repository's own top folder (or a bare
 * repository's own folder), so a plain folder inside a repository is never
 * read as that repository. git's own answer is compared with the real path,
 * which works for any folder name; GIT_CEILING_DIRECTORIES would not, as it
 * splits on ":".
 */
async function mustBeRepositoryTop(
  repo: string,
  real: string,
): Promise<void> {
  const refuse = (why: string) =>
    new Error(`${repo} is not the top folder of a git repository (${why}).`);
  const bare = await gitRead(repo, [
    "rev-parse",
    "--is-bare-repository",
  ]);
  if (!bare.ok) throw refuse(bare.error);
  const where = await gitRead(
    repo,
    bare.text.trim() === "true"
      ? ["rev-parse", "--absolute-git-dir"]
      : ["rev-parse", "--show-toplevel"],
  );
  if (!where.ok) throw refuse(where.error);
  let top: string;
  try {
    top = await Deno.realPath(where.text.trim());
  } catch (error) {
    throw refuse(reason(error));
  }
  if (top !== real) throw refuse(`git found ${top}`);
}

/** The copy's text at a commit, read with git show. Throws with the reason. */
async function copyAt(args: DiffArgs): Promise<string> {
  let real: string;
  try {
    real = await Deno.realPath(args.repo);
  } catch (error) {
    throw new Error(`${args.repo}: ${reason(error)}`);
  }
  await mustBeRepositoryTop(args.repo, real);
  const exists = await gitRead(args.repo, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${args.commit}^{commit}`,
  ]);
  if (!exists.ok) {
    throw new Error(
      exists.error === ""
        ? `unknown commit ${args.commit} in ${args.repo}.`
        : `${args.repo}: cannot read commit ${args.commit} (${exists.error}).`,
    );
  }
  const copy = await gitRead(args.repo, [
    "show",
    "--no-textconv",
    `${args.commit}:${args.path}`,
  ]);
  if (!copy.ok) {
    throw new Error(
      `${args.path} is not in commit ${args.commit} (${copy.error}).`,
    );
  }
  return copy.text;
}

/** One line's text for a value, short enough to read. */
function shown(value: unknown): string {
  return value === undefined ? "absent" : JSON.stringify(value);
}

/**
 * Compare a copy of a request's spec, read with git show at a full commit
 * ID, with the live agreed spec, listing each differing field.
 */
export async function diff(args: DiffArgs): Promise<DiffItem[]> {
  const { number } = args;
  const text = await copyAt(args);
  const live = await liveRequest(number);
  const t = target(number, live, args.version);
  const source = `${args.commit}:${args.path}`;
  const base = {
    number,
    source,
    ...(t.version === undefined ? {} : { version: t.version }),
  };
  const label = t.version === undefined
    ? `#${number}`
    : `#${number} version ${t.version}`;
  if (t.agreedHash === undefined || t.content === undefined) {
    return [{
      ...base,
      kind: "not agreed",
      line: `${label} is not agreed, so there is nothing to compare with.`,
    }];
  }
  const copy = specFromText(text);
  if (typeof copy === "string") {
    return [{
      ...base,
      kind: "unreadable",
      reason: copy,
      line: `${source}: unreadable (${copy}).`,
    }];
  }
  const found: Difference[] = [];
  differences(hashed(t.content), hashed(copy), "", found);
  if (found.length === 0) {
    return [{
      ...base,
      kind: "same",
      line: `${source}: no differences from ${label}.`,
    }];
  }
  return found.map((d) => ({
    ...base,
    kind: "field" as const,
    field: d.field,
    ...(d.agreed === undefined
      ? {}
      : { agreedValue: JSON.stringify(d.agreed) }),
    ...(d.copy === undefined ? {} : { copyValue: JSON.stringify(d.copy) }),
    line: `${d.field}: agreed ${shown(d.agreed)}, copy ${shown(d.copy)}.`,
  }));
}

// --- export (Capture request #775) ------------------------------------------

/** Arguments for `export`: which requests, which version, and where. */
export const ExportArgsSchema = z.object({
  numbers: z.array(z.number().int()).min(1).describe(
    "The Capture request numbers to export.",
  ),
  version: z.number().int().optional().describe(
    "The agreed version to export, for a single request; default each request's latest agreed version.",
  ),
  folder: z.string().min(1).describe(
    "The folder to write into, usually a repository root: files go to spec/requests/<request id>/ under it.",
  ),
}).refine((a) => a.version === undefined || a.numbers.length === 1, {
  message: "Name a version only when exporting one request.",
  path: ["version"],
});
/** The inputs of one export run. */
export type ExportArgs = z.infer<typeof ExportArgsSchema>;

/** A personal detail found in the spec text: where, and what kind. Never the detail itself. */
export const FindingSchema = z.object({
  field: z.string(),
  kind: z.enum(["email", "home path"]),
});
/** A personal detail found in the spec text. */
export type Finding = z.infer<typeof FindingSchema>;

/** One request's answer from export. */
export const ExportItemSchema = z.object({
  answer: z.enum(["written", "unchanged", "not agreed", "failed"]),
  line: z.string(),
  number: z.number().int(),
  requestId: z.string().optional(),
  version: z.number().int().optional(),
  specHash: z.string().optional(),
  path: z.string().optional(),
  provenancePath: z.string().optional(),
  findings: z.array(FindingSchema).optional(),
  reason: z.string().optional(),
  /** Files a written export couldn't remove afterwards, such as temp files. */
  left: z.array(z.string()).optional(),
});
/** One request's answer from export. */
export type ExportItem = z.infer<typeof ExportItemSchema>;

/** One export run's result. Holds ids, hashes, paths and field paths, never people. */
export const ExportResultSchema = z.object({
  args: ExportArgsSchema,
  items: z.array(ExportItemSchema),
  ranAt: z.iso.datetime(),
});
/** One export run's result. */
export type ExportResult = z.infer<typeof ExportResultSchema>;

/** Request statuses whose agreed spec can be handed to a builder. */
const EXPORTABLE = new Set(["agreed", "building", "released"]);

/** An agreed date as Capture writes it: an ISO-8601 date-time with a zone. */
const AGREED_AT = z.iso.datetime({ offset: true });

/** A request id that is safe as one folder name. */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const HOME_PATH =
  /(?:^|[^A-Za-z0-9_])(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^\s/\\]+/;

/** The kinds of personal detail a piece of text holds. */
function detailKinds(text: string): Finding["kind"][] {
  const kinds: Finding["kind"][] = [];
  if (HOME_PATH.test(text)) kinds.push("home path");
  if (EMAIL.test(text)) kinds.push("email");
  return kinds;
}

/**
 * A finding's field path. A field name that isn't a plain name is shown by
 * its position in its object, as `{N}`, so a name holding a detail is never
 * repeated.
 */
function findingPath(parent: string, key: string, position: number): string {
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) {
    return parent === "" ? key : `${parent}.${key}`;
  }
  return `${parent}{${position}}`;
}

/** Where the spec, its field names included, holds an email address or a home-folder path. */
function personalDetails(value: unknown, at: string, out: Finding[]): void {
  const add = (field: string, text: string) => {
    for (const kind of detailKinds(text)) {
      if (!out.some((f) => f.field === field && f.kind === kind)) {
        out.push({ field, kind });
      }
    }
  };
  if (typeof value === "string") {
    add(at, value);
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => personalDetails(item, fieldPath(at, i), out));
  } else if (isObject(value)) {
    const keys = Object.keys(value);
    for (const key of [...keys].sort()) {
      const path = findingPath(at, key, keys.indexOf(key));
      add(path, key);
      personalDetails(value[key], path, out);
    }
  }
}

/**
 * Make the folders `parts` under `folder` one at a time, each only after the
 * one above it is checked to be inside `realRoot`, so a symlink can't lead a
 * write elsewhere. Gives the last folder's real path and the folders it made,
 * outermost first.
 */
async function makeInside(
  folder: string,
  realRoot: string,
  parts: string[],
): Promise<{ dir: string; realDir: string; made: string[] }> {
  const made: string[] = [];
  let dir = folder;
  let realDir = realRoot;
  try {
    for (const part of parts) {
      dir = `${dir}/${part}`;
      try {
        await Deno.mkdir(dir);
        made.push(dir);
      } catch (error) {
        if (!(error instanceof Deno.errors.AlreadyExists)) throw error;
      }
      const inside = realRoot === "/" ? "/" : `${realRoot}/`;
      realDir = await Deno.realPath(dir);
      if (!realDir.startsWith(inside)) {
        throw new Error(
          `${parts.join("/")} leads outside ${folder}, so nothing was written`,
        );
      }
    }
  } catch (error) {
    await removeFolders(made);
    throw error;
  }
  return { dir, realDir, made };
}

/** Remove folders this run made, innermost first, if they are still empty folders. */
async function removeFolders(made: string[]): Promise<void> {
  for (const folder of [...made].reverse()) {
    try {
      if ((await Deno.lstat(folder)).isDirectory) await Deno.remove(folder);
    } catch {
      // Not empty, gone, or replaced: leave it.
    }
  }
}

/** What is at a file's name: nothing, the same text, or other text. Anything but a plain file is refused. */
async function present(
  path: string,
  text: string,
): Promise<"absent" | "same" | "differs"> {
  let info: Deno.FileInfo;
  try {
    info = await Deno.lstat(path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return "absent";
    throw error;
  }
  if (!info.isFile) {
    throw new Error(`${path} is not a plain file, so nothing was written`);
  }
  return await Deno.readTextFile(path) === text ? "same" : "differs";
}

/** A file this run wrote under a temp name, to be linked to its real name. */
interface Staged {
  path: string;
  text: string;
  temp: string;
  dev: number;
  ino: number | null;
  published: boolean;
}

/** True when `path` names the very file this run wrote as `s`. */
async function isOurs(path: string, s: Staged): Promise<boolean> {
  try {
    const info = await Deno.lstat(path);
    return info.isFile && s.ino !== null && info.ino === s.ino &&
      info.dev === s.dev;
  } catch {
    return false;
  }
}

/** True when `path`'s real path is the file of that name directly in `realDir`. */
async function directlyIn(path: string, realDir: string): Promise<boolean> {
  try {
    return await Deno.realPath(path) ===
      `${realDir}/${path.slice(path.lastIndexOf("/") + 1)}`;
  } catch {
    return false;
  }
}

/**
 * Write `text` to a new temp file next to `path`, never through an existing
 * name, then check that it reads back the same. The file is added to
 * `staged` as soon as it exists, so it can be taken back.
 */
async function stage(
  path: string,
  text: string,
  staged: Staged[],
): Promise<void> {
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  const bytes = new TextEncoder().encode(text);
  const file = await Deno.open(temp, { write: true, createNew: true });
  let info: Deno.FileInfo;
  try {
    info = await file.stat();
  } catch (error) {
    // Without its inode the file can't be told apart later, so it goes now.
    file.close();
    const kept = await Deno.remove(temp).then(
      () => "",
      () => `; ${temp} could not be removed`,
    );
    throw new Error(`${reason(error)}${kept}`);
  }
  try {
    staged.push({
      path,
      text,
      temp,
      dev: info.dev,
      ino: info.ino,
      published: false,
    });
    for (let done = 0; done < bytes.length;) {
      done += await file.write(bytes.subarray(done));
    }
  } finally {
    file.close();
  }
  // Where the temp file landed is checked once it has its real name (see
  // publish): a temp file that landed elsewhere can't be linked from here.
  if (await Deno.readTextFile(temp) !== text) {
    throw new Error(`${temp} didn't read back as written`);
  }
}

/**
 * Give a staged file its real name without replacing anything there, then
 * check that the name is the file written, in `realDir`. Answers whether it
 * published the file (false when the same text was put there meanwhile).
 */
async function publish(s: Staged, realDir: string): Promise<boolean> {
  try {
    await Deno.link(s.temp, s.path);
  } catch (error) {
    if (error instanceof Deno.errors.NotSupported) {
      throw new Error(
        "the folder's filesystem doesn't support hard links, which export needs so that it never replaces a file; nothing was written",
      );
    }
    if (!(error instanceof Deno.errors.AlreadyExists)) throw error;
    if (await present(s.path, s.text) === "same") return false;
    throw new Error(
      `a different file appeared at ${s.path} meanwhile; it was kept and nothing was written`,
    );
  }
  s.published = true;
  if (!(await isOurs(s.path, s)) || !(await directlyIn(s.path, realDir))) {
    throw new Error(`${s.path} led outside the folder, so nothing was written`);
  }
  return true;
}

/** Remove what this run wrote. Gives the names it couldn't take back. */
async function takeBack(staged: Staged[], all: boolean): Promise<string[]> {
  const left: string[] = [];
  for (const s of staged) {
    const names = all && s.published ? [s.path, s.temp] : [s.temp];
    for (const name of names) {
      if (await isOurs(name, s)) {
        await Deno.remove(name).catch(() => left.push(name));
      } else if (name === s.path) {
        left.push(name);
      }
    }
  }
  return left;
}

/** True when a provenance record this run didn't publish is at `path` and names `specHash`. */
async function adoptedBy(
  path: string,
  specHash: string,
  ours: Staged | undefined,
): Promise<boolean> {
  if (ours?.published) return false;
  try {
    if (!(await Deno.lstat(path)).isFile) return false;
    const record: unknown = JSON.parse(await Deno.readTextFile(path));
    return isObject(record) && record.specHash === specHash;
  } catch {
    return false;
  }
}

/** Export one request's agreed spec under `folder`. */
async function exportOne(
  number: number,
  version: number | undefined,
  folder: string,
  realRoot: string,
): Promise<ExportItem> {
  const live = await liveRequest(number);
  if (live.id === undefined) throw new Error(`#${number} has no request id.`);
  const id = live.id;
  const base = { number, requestId: id };
  const notAgreed = (v: number | undefined): ExportItem => ({
    ...base,
    ...(v === undefined ? {} : { version: v }),
    answer: "not agreed",
    line: `#${number}${v === undefined ? "" : ` version ${v}`} is not agreed${
      live.status === undefined ? "" : ` (status: ${live.status})`
    }, so nothing was written.`,
  });
  // The status comes first: a request that isn't agreed is "not agreed",
  // whatever version is named.
  if (!EXPORTABLE.has(live.status ?? "")) return notAgreed(version);
  const t = target(number, live, version);
  if (
    t.agreedHash === undefined || t.content === undefined ||
    t.version === undefined
  ) {
    return notAgreed(t.version);
  }
  const v = t.version;
  const content = t.content;
  const failed = (why: string): ExportItem => ({
    ...base,
    version: v,
    answer: "failed",
    reason: why,
    line: `#${number} version ${v} failed: ${why}.`,
  });
  if (!SAFE_ID.test(id) || id.includes("..")) {
    return failed("the request id isn't a folder name, so nothing was written");
  }
  if (live.title === undefined || live.title.trim() === "") {
    return failed(
      "the request has no title for its provenance record, so nothing was written",
    );
  }
  const inTitle = detailKinds(live.title);
  if (inTitle.length > 0) {
    return failed(
      `the request's title holds ${
        inTitle.map((k) => k === "email" ? "an email address" : "a home path")
          .join(" and ")
      }, which its provenance record mustn't; revise the title in Capture and export again. Nothing was written`,
    );
  }
  const plain = (text: string) =>
    text.replace(/\s+/g, " ").trim().toLowerCase();
  if (live.people.some((p) => plain(live.title!).includes(plain(p)))) {
    return failed(
      "the request's title holds the name or email of one of its participants, which its provenance record mustn't; revise the title in Capture and export again. Nothing was written",
    );
  }
  const agreedAt = live.agreements.findLast((a) => a.specVersion === v)
    ?.agreedAt;
  if (typeof agreedAt !== "string" || !AGREED_AT.safeParse(agreedAt).success) {
    return failed(
      "the agreement has no agreed date that is an ISO-8601 date-time for the provenance record, so nothing was written",
    );
  }
  const specHash = t.agreedHash;
  // The exact object written must hash to the agreed hash: no field left
  // out, and no part of it read as an outcome-spec document.
  const computed = await sha256Hex(canonicalJson(content));
  if (computed !== specHash) {
    return failed(
      `the agreed hash is ${specHash} but the stored content hashes to ${computed}; nothing was written or replaced`,
    );
  }
  const specText = `${JSON.stringify(content, null, 2)}\n`;
  const provText = `${
    JSON.stringify(
      { requestId: id, title: live.title, version: v, specHash, agreedAt },
      null,
      2,
    )
  }\n`;
  const { dir, realDir, made } = await makeInside(folder, realRoot, [
    "spec",
    "requests",
    id,
  ]);
  const path = `${dir}/outcome-spec.v${v}.json`;
  const provenancePath = `${dir}/outcome-spec.v${v}.provenance.json`;
  const pair = [{ path, text: specText }, {
    path: provenancePath,
    text: provText,
  }];
  // One run at a time per request: the lock is made with an exclusive
  // create, and one already there is reported, never broken.
  const lock = `${dir}/export.lock`;
  try {
    await Deno.writeTextFile(lock, "", { createNew: true });
  } catch (error) {
    await removeFolders(made);
    return failed(
      error instanceof Deno.errors.AlreadyExists
        ? `${lock} is there, so another export of this request is running or one stopped without removing it; remove it once no export is running. Nothing was written`
        : `${lock} could not be made (${
          reason(error)
        }), so nothing was written`,
    );
  }
  const unlock = () => Deno.remove(lock).then(() => [], () => [lock]);
  // Both files are written under temp names and checked before either gets
  // its real name; nothing there already is ever replaced.
  const staged: Staged[] = [];
  let wrote = false;
  try {
    const states: Array<"absent" | "same" | "differs"> = [];
    for (const p of pair) states.push(await present(p.path, p.text));
    const other = pair.find((_, i) => states[i] === "differs");
    if (other) {
      throw new Error(
        `a different file is already at ${other.path}; it was kept and nothing was written`,
      );
    }
    for (const [i, p] of pair.entries()) {
      if (states[i] === "absent") await stage(p.path, p.text, staged);
    }
    for (const s of staged) wrote = (await publish(s, realDir)) || wrote;
  } catch (error) {
    // A spec that a provenance record someone else put there now points to
    // belongs to that record: it stays.
    const spec = staged.find((s) => s.path === path);
    if (
      spec?.published &&
      await adoptedBy(
        provenancePath,
        specHash,
        staged.find((s) => s.path === provenancePath),
      )
    ) {
      spec.published = false;
    }
    const left = [...await takeBack(staged, true), ...await unlock()];
    await removeFolders(made);
    return failed(
      `${reason(error)}${
        left.length === 0
          ? ""
          : `; ${left.join(" and ")} could not be taken back`
      }`,
    );
  }
  const left = [...await takeBack(staged, false), ...await unlock()];
  const findings: Finding[] = [];
  personalDetails(content, "", findings);
  const flagged = findings.length === 0
    ? ""
    : `; personal details to revise in the spec: ${
      findings.map((f) => `${f.field} (${f.kind})`).join(", ")
    }`;
  return {
    ...base,
    version: v,
    specHash,
    path,
    provenancePath,
    findings,
    ...(left.length === 0 ? {} : { left }),
    answer: wrote ? "written" : "unchanged",
    line: `#${number} version ${v} ${
      wrote ? "written" : "unchanged"
    } at ${path}, hash ${specHash}${flagged}${
      left.length === 0 ? "" : `; ${left.join(" and ")} could not be removed`
    }.`,
  };
}

/**
 * Write each chosen request's agreed specification, exactly as agreed and
 * with no participant details, with a provenance record, into a folder.
 */
export async function exportSpecs(args: ExportArgs): Promise<ExportItem[]> {
  const folder = args.folder.length > 1
    ? args.folder.replace(/\/+$/, "")
    : args.folder;
  let realRoot: string;
  try {
    realRoot = await Deno.realPath(folder);
    if (!(await Deno.stat(realRoot)).isDirectory) {
      throw new Error("not a folder");
    }
  } catch (error) {
    throw new Error(`${args.folder}: ${reason(error)}`);
  }
  const items: ExportItem[] = [];
  for (const number of args.numbers) {
    try {
      items.push(await exportOne(number, args.version, folder, realRoot));
    } catch (error) {
      const why = reason(error);
      items.push({
        number,
        answer: "failed",
        reason: why,
        line: `#${number} failed: ${why}`,
      });
    }
  }
  return items;
}

/** What the methods call. Tests swap them here to check the wiring without the real behaviour. */
export const behaviour = {
  run,
  verify,
  diff,
  export: exportSpecs,
  useReader,
};

interface MethodContext {
  globalArgs: GlobalArgs;
  readModelData?: ReadData;
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** Give the behaviour the context's reader of other models' data. */
function useContextReader(context: MethodContext): void {
  const reader = context.readModelData;
  behaviour.useReader((modelName, specName) =>
    reader ? reader(modelName, specName) : Promise.resolve([])
  );
}

/**
 * The `@puddleworks/capture-spec` model: `run` checks configured copies,
 * `verify` recomputes a spec's hash, `diff` lists the fields a copy at a
 * commit changes, and `export` writes agreed specs for builders. Each writes
 * one result; a run that fails writes nothing.
 */
export const model = {
  type: "@puddleworks/capture-spec",
  version: "2026.12.26.2",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.12.26.1",
      description:
        "Adds the verify and diff methods. No setting is added, removed or renamed.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.26.2",
      description:
        "Adds the export method. No setting is added, removed or renamed.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    result: {
      description:
        "The agreed spec version and hash, who agreed it and when, and one line per configured folder: the copy matches, differs (naming its version) or is missing.",
      schema: ResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
    verification: {
      description:
        "One verdict on a request's spec: match, mismatch (with both hashes), not agreed, or unreadable with the reason.",
      schema: VerifyResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
    diff: {
      description:
        "Each field where a copy at a commit differs from the agreed spec, with both values, or 'no differences'.",
      schema: DiffResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
    export: {
      description:
        "Each request's export: written, unchanged, not agreed, or failed with the reason, with the files' paths and any personal details flagged by field path.",
      schema: ExportResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
  },
  methods: {
    run: {
      description:
        "Answer a Capture request number with its agreed specification version and hash, who agreed it and when, and whether each configured copy of the spec still matches.",
      arguments: RunArgsSchema,
      execute: async (args: RunArgs, context: MethodContext) => {
        useContextReader(context);
        const items = await behaviour.run(args, context.globalArgs);
        const result: Result = { args, items, ranAt: new Date().toISOString() };
        const handle = await context.writeResource("result", "result", result);
        return { dataHandles: [handle] };
      },
    },
    verify: {
      description:
        "Recompute the canonical SHA-256 of a request's spec, from the live Capture record or a file, and compare it with the agreed hash.",
      arguments: VerifyArgsSchema,
      execute: async (args: VerifyArgs, context: MethodContext) => {
        useContextReader(context);
        const items = await behaviour.verify(args);
        const result: VerifyResult = {
          args,
          items,
          ranAt: new Date().toISOString(),
        };
        const handle = await context.writeResource(
          "verification",
          "verification",
          result,
        );
        return { dataHandles: [handle] };
      },
    },
    diff: {
      description:
        "Read a copy of a request's spec with git show at a full commit ID and list each field that differs from the live agreed spec, with both values.",
      arguments: DiffArgsSchema,
      execute: async (args: DiffArgs, context: MethodContext) => {
        useContextReader(context);
        const items = await behaviour.diff(args);
        const result: DiffResult = {
          args,
          items,
          ranAt: new Date().toISOString(),
        };
        const handle = await context.writeResource("diff", "diff", result);
        return { dataHandles: [handle] };
      },
    },
    export: {
      description:
        "Write each chosen agreed request's specification, exactly as agreed and with no participant details, with a provenance record, under spec/requests/<request id>/ in the folder given; check each file reproduces the agreed hash and flag personal details in the spec text.",
      arguments: ExportArgsSchema,
      execute: async (args: ExportArgs, context: MethodContext) => {
        useContextReader(context);
        const items = await behaviour.export(args);
        const result: ExportResult = {
          args,
          items,
          ranAt: new Date().toISOString(),
        };
        const handle = await context.writeResource("export", "export", result);
        return { dataHandles: [handle] };
      },
    },
  },
};
