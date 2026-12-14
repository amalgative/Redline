/** Filename without its trailing `.pdf` extension, falling back to `"document"`. */
export const stem = (name: string): string => name.replace(/\.pdf$/i, "") || "document";
