/** Types for `releaseLayout.mjs`. */

export declare const PUBLIC_REPOSITORY: string;
export declare function versionTag(canonical: string): string;
export declare function feedTag(channel: string): string;
export declare function assetUrl(tag: string, name: string): string;
export declare function releasePage(tag: string): string;
export declare function updaterEndpoint(channel: string): string;
export declare function uploadName(localName: string, version: string): string;
export declare const SAFE_ASSET_NAME: RegExp;
export declare const FEED_FILE_PATTERN: string;
export declare const FEED_CHANNELS: readonly string[];
export declare const OLD_FEED_URL: string;
export declare function dlRedirectHtaccess(): string;
