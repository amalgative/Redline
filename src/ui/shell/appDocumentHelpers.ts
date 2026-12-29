export const fileNameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;
