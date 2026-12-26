// Which files of packages/vimma-core/src are modules, by name. Imports nothing, so a script that
// must run without `npm ci` (mutation.yml's report job runs tools/mutation/merge.ts, whose
// shard.ts selects core files with isCoreModule) can use it without pulling in sync-core.ts and
// the type stripper it imports.

/** A core module written in TypeScript: `x.ts`, not a declaration file. */
export const isTypeScript = (file: string): boolean =>
  file.endsWith(".ts") && !file.endsWith(".d.ts");

/**
 * Whether a file of the package is a module, by its name: `x.mjs`, or `x.ts` that is not a
 * declaration file. The checks that read core's sources (the layering check, the `any` ratchet,
 * the Stryker shards, the security source tests) select files with it, so that none of them stops
 * seeing a module once it is converted to TypeScript (#1246). Which folders a check reads, vendor/
 * or not, stays the check's own choice.
 */
export const isCoreModule = (file: string): boolean => file.endsWith(".mjs") || isTypeScript(file);
