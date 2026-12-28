export interface SymbolLabelMeta {
  readonly hasLabel?: boolean;
  readonly defaultLabel?: string;
  readonly autoIncrement?: boolean;
}

type SymbolLookupFn = (id: string) => SymbolLabelMeta | undefined;

let lookupFn: SymbolLookupFn | null = null;

export function registerSymbolLookup(fn: SymbolLookupFn): void {
  lookupFn = fn;
}

export function lookupSymbolMeta(id: string): SymbolLabelMeta | undefined {
  return lookupFn?.(id);
}
