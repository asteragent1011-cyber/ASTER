export declare const DATA_DIR_NAME: string;
export declare const LEGACY_DATA_DIR_NAMES: readonly string[];
export type DataDirMigration = "none" | "moved" | "moved-unlinked" | "failed";
export interface MigrateOptions {
  platform?: NodeJS.Platform;
  linkName?: string;
  fs?: Partial<{
    existsSync(path: string): boolean;
    renameSync(from: string, to: string): void;
    symlinkSync(target: string, path: string, type?: string): void;
    isRealDirectory(path: string): boolean;
  }>;
}
export declare function defaultDataDir(home: string): string;
export declare function legacyDataDirs(home: string): string[];
export declare function migrateLegacyDataDir(dataDir: string, legacyDirs: readonly string[], options?: MigrateOptions): DataDirMigration;
