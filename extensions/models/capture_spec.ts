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

/** What the run method calls. Tests swap `run` here to check the wiring without the real behaviour. */
export const behaviour = { run, useReader };

interface MethodContext {
  globalArgs: GlobalArgs;
  readModelData?: ReadData;
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** The `@puddleworks/capture-spec` model: one `run` method that writes one result. */
export const model = {
  type: "@puddleworks/capture-spec",
  version: "2026.12.10.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    result: {
      description:
        "The agreed spec version and hash, who agreed it and when, and one line per configured folder: the copy matches, differs (naming its version) or is missing.",
      schema: ResultSchema,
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
        const reader = context.readModelData;
        behaviour.useReader((modelName, specName) =>
          reader ? reader(modelName, specName) : Promise.resolve([])
        );
        const items = await behaviour.run(args, context.globalArgs);
        const result: Result = { args, items, ranAt: new Date().toISOString() };
        const handle = await context.writeResource("result", "result", result);
        return { dataHandles: [handle] };
      },
    },
  },
};
