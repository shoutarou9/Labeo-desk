export function readVersions(dir: string): { pkg: string; tauri: string; cargo: string };
export function versionsMatch(v: { pkg: string; tauri: string; cargo: string }): boolean;
export function tagVersion(tag: string): string;
export function versionsMatchTag(v: { pkg: string; tauri: string; cargo: string }, tag: string): boolean;
export function fitsWindows(pkg: { os?: readonly string[] } | undefined): boolean;
export function keepPackagedFile(rel: string): boolean;
export function productionPackages(
  packages: Readonly<Record<string, {
    dependencies?: Readonly<Record<string, string>>;
    optionalDependencies?: Readonly<Record<string, string>>;
    peerDependencies?: Readonly<Record<string, string>>;
    peerDependenciesMeta?: Readonly<Record<string, { optional?: boolean }>>;
    os?: readonly string[];
    optional?: boolean;
    dev?: boolean;
  }>>,
  rootDeps: readonly string[],
): string[];
export function stageSidecarDeps(dir: string): string;
