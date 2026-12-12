/**
 * Types for `serverUnderTest.mjs`. It stays plain `.mjs` because
 * `tools/canvas-drive/huddleServer.mjs` imports it under bare `node`; this declaration exists
 * so the live tests can import it under `tsc -p tsconfig.test.json`.
 */

export interface SchemaLocation {
  name: string;
  /** Path inside the servers checkout. */
  server: string;
  /** Path inside this repository. */
  client: string;
}

export const SCHEMAS: { huddle: SchemaLocation; planroom: SchemaLocation };

/** The value of `export const <name> = "<value>"` in a source text, or null. */
export function schemaVersionIn(source: string, name: string): string | null;

/** Null when the booted servers tree and this client agree on the schema version; else why not. */
export function schemaMismatch(serversDir: string, clientRoot: string, which: "huddle" | "planroom"): string | null;
