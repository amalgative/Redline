/** Pure path-resolution helpers for cross-file hyperlinks and `/GoToR` export. */

export interface OpenDocRef {
  id: string;
  name: string;
  path?: string | null;
  amedPath?: string | null;
}

export interface LinkedFileResolveContext {
  activeDocPath?: string | null;
  openDocs: readonly OpenDocRef[];
  setPaths?: readonly string[];
  folderDir?: string | null;
}

/** Extract the final path segment for POSIX, Windows, and browser `fs://` paths. */
export function basenameOf(p: string): string {
  const cleaned = p.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] ?? cleaned;
}

/** Extract the parent directory prefix (including separator), or `null` for bare names. */
export function dirOf(p: string): string | null {
  const match = /^(.*[\\/])[^\\/]+$/.exec(p);
  if (!match) return null;
  // Treat a virtual `fs://id` root as having no parent prefix beyond itself.
  if (p.startsWith("fs://") && match[1] === "fs://") return null;
  return match[1] ?? null;
}

/** Returns `true` when `p` is an OS-absolute path or browser FSA virtual URI. */
export function isAbsoluteDocPath(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("fs://");
}

function joinPath(dir: string, rel: string): string {
  const cleanRel = rel.replace(/^\.[\\/]/, "");
  if (dir.endsWith("/") || dir.endsWith("\\")) return `${dir}${cleanRel}`;
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return `${dir}${sep}${cleanRel}`;
}

/**
 * Resolve a linked target path (possibly a relative PDF filename from `/GoToR`
 * or a cross-sheet auto-link) against currently open documents, the active Set,
 * the active document's directory, and the Folder panel directory.
 */
export function resolveLinkedFilePath(rawPath: string, ctx: LinkedFileResolveContext): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return rawPath;

  const exactOpen = ctx.openDocs.find((d) => d.path === trimmed || d.amedPath === trimmed);
  if (exactOpen) return exactOpen.path ?? exactOpen.amedPath ?? trimmed;

  if (!isAbsoluteDocPath(trimmed)) {
    const targetName = basenameOf(trimmed).toLowerCase();

    const byOpenName = ctx.openDocs.find((d) => {
      const pName = d.path ? basenameOf(d.path).toLowerCase() : "";
      return pName === targetName || d.name.toLowerCase() === targetName;
    });
    if (byOpenName) return byOpenName.path ?? byOpenName.amedPath ?? trimmed;

    if (ctx.setPaths?.length) {
      const exactSet = ctx.setPaths.find((p) => p === trimmed);
      if (exactSet) return exactSet;
      const bySetName = ctx.setPaths.find((p) => basenameOf(p).toLowerCase() === targetName);
      if (bySetName) return bySetName;
    }

    const activeDir = ctx.activeDocPath ? dirOf(ctx.activeDocPath) : null;
    if (activeDir) return joinPath(activeDir, trimmed);

    if (ctx.folderDir) return joinPath(ctx.folderDir, trimmed);
  }

  return trimmed;
}

/**
 * Format a `/GoToR` filespec target relative to `sourcePath` when both live in
 * the same directory so exported folder/set PDFs remain portable.
 */
export function formatGoToRTarget(targetPath: string, sourcePath?: string | null): string {
  if (!sourcePath) return targetPath;
  const targetDir = dirOf(targetPath);
  const sourceDir = dirOf(sourcePath);
  if (targetDir && sourceDir && targetDir === sourceDir) {
    return basenameOf(targetPath);
  }
  return targetPath;
}
