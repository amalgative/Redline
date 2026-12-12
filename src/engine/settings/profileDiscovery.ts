import { profileRegistryRead, profileRegistryWrite } from "../../ipc/commands";
import {
  buildRegistry,
  parseProfileFile,
  profileFileName,
  toProfileFile,
  type ProfileParse,
  type Registry,
} from "./profileRegistry";
import type { WorkspaceView } from "./rolePresets";

/**
 * The IO half of the `.amedprofile` registry (`Feature_list.md:18`).
 *
 * ## ⚠⚠ THIS FILE IS DELIBERATELY THIN, AND THAT IS THE DESIGN
 *
 * Everything that can be decided without a filesystem is decided in
 * `profileRegistry.ts`, which is why that file has eighteen tests and this one
 * has none. The split is the same one `engine/settings/bootLoad.ts` makes and
 * for the same reason: *"moving them fixes the bug and leaves no guard"*. What
 * is left here is a loop and two `await`s.
 *
 * ⚠ So a change to WHAT is accepted belongs next door. A change here is a change
 * to how bytes are fetched, and is the part a probe has to see.
 */

/**
 * Scan the registry directory and merge what is there into the five presets.
 *
 * ⚠⚠ **Never rejects.** A registry that throws at boot would take the picker
 * with it, and the picker's five built-in roles are exactly the fallback §23
 * asks for (*"fallback to default configurations, preventing UI crashes"*). A
 * failure to even read the directory is reported as a warning and the presets
 * stand.
 */
export async function discoverProfiles(): Promise<Registry> {
  let files: Awaited<ReturnType<typeof profileRegistryRead>>;
  try {
    files = await profileRegistryRead();
  } catch (e) {
    return { ...buildRegistry([]), warnings: [`workspace views could not be read: ${String(e)}`] };
  }
  const parsed: ProfileParse[] = files.map((f) =>
    f.raw === null
      ? ({ kind: "rejected", reason: `${f.name}: could not be read (${f.error ?? "unknown error"})` } as const)
      : parseProfileFile(f.raw, f.name, f.path),
  );
  return buildRegistry(parsed);
}

/**
 * Write a view into the registry directory, so the next scan finds it.
 *
 * ⚠ This is `Feature_list.md:19`'s *"export"*: the file lands in the
 * auto-discovery directory rather than somewhere the user then has to move it
 * from. The path it landed at is returned so the Creator can say where.
 */
export async function exportProfile(view: WorkspaceView): Promise<string> {
  const json = JSON.stringify(toProfileFile(view), null, 2);
  return await profileRegistryWrite(profileFileName(view.id), json);
}
