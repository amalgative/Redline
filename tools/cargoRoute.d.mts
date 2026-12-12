export function shq(s: string): string;
export function cargoRoute(
  root: string,
  io?: { has?: (bin: string) => boolean; env?: Record<string, string | undefined> },
): { via: string | null; cargo: ((args: string[]) => string[]) | null; shell: ((argv: string[]) => string[]) | null };
