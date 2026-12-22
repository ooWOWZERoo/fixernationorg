export const TEST_HOST: string;
export const TEST_POOL_HOST: string;
export const TEST_DB: string;
export const TEST_ROLE: string;
export function testDatabaseUrls(env?: Record<string, string | undefined>): {
  databaseUrl: string;
  directUrl: string;
};
export function assertPreviewDatabase(env?: Record<string, string | undefined>): void;
