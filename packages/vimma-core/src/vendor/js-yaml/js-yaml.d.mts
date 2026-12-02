/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Types for the vendored js-yaml.mjs (MIT, see LICENSE), written for vimma: only what vimma
// uses. tsc uses these declarations instead of type-checking the upstream JavaScript.
export interface Schema {
  readonly __schema: unique symbol;
}
export declare const CORE_SCHEMA: Schema;
export interface LoadOptions {
  schema?: Schema;
  json?: boolean;
  maxDepth?: number;
  maxAliases?: number;
  maxTotalMergeKeys?: number;
}
export declare function load(input: string, options?: LoadOptions): unknown;
export declare class YAMLException extends Error {
  reason: string;
  mark: { line: number; column: number } | null;
}
