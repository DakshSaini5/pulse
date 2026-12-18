/**
 * Fail-closed guard for destructive, seeding, enrichment, or load-testing scripts.
 * Refuses to execute unless explicitly targeting an isolated local/test database.
 */
const PRODUCTION_HOST_PATTERNS = [
  /supabase\.com$/i,
  /supabase\.co$/i,
  /pooler\.supabase\.com$/i,
  /neon\.tech$/i,
  /railway\.app$/i,
  /railway\.internal$/i,
  /rds\.amazonaws\.com$/i,
  /obaagggmiliudomvvfab/i,
];

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function validateIsolatedTestDatabaseEnv(env: NodeJS.ProcessEnv = process.env): {
  allowed: boolean;
  reason?: string;
} {
  if (env.NODE_ENV === 'production') {
    return { allowed: false, reason: 'NODE_ENV is set to production.' };
  }

  if (env.ALLOW_NON_PROD_DB_MUTATION !== 'YES_ISOLATED_TEST_DB') {
    return {
      allowed: false,
      reason: 'Missing explicit opt-in ALLOW_NON_PROD_DB_MUTATION=YES_ISOLATED_TEST_DB.',
    };
  }

  const urls = [env.DATABASE_URL, env.DIRECT_URL].filter((u): u is string => Boolean(u && u.trim()));
  if (urls.length === 0) {
    return { allowed: false, reason: 'No DATABASE_URL or DIRECT_URL configured; failing closed.' };
  }

  const explicitTestHost = (env.PULSE_TEST_DB_HOST || '').trim().toLowerCase();

  for (const rawUrl of urls) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { allowed: false, reason: 'Unparseable database URL; failing closed.' };
    }

    const host = parsed.hostname.toLowerCase();
    if (!host) {
      return { allowed: false, reason: 'Database URL missing hostname; failing closed.' };
    }

    if (PRODUCTION_HOST_PATTERNS.some((re) => re.test(host) || re.test(rawUrl))) {
      return {
        allowed: false,
        reason: `Target host "${host}" matches a known production/cloud database pattern.`,
      };
    }

    const isAllowedLocal = LOCAL_HOSTS.has(host) || (explicitTestHost && host === explicitTestHost);
    if (!isAllowedLocal) {
      return {
        allowed: false,
        reason: `Target host "${host}" is not an allowed isolated local/test host (set PULSE_TEST_DB_HOST only for verified non-prod test DBs).`,
      };
    }

    const dbName = parsed.pathname.replace(/^\//, '').toLowerCase();
    if (!dbName || (!dbName.includes('test') && !dbName.includes('local') && !dbName.includes('dev') && !dbName.includes('isolated'))) {
      return {
        allowed: false,
        reason: `Database name "${dbName || '(empty)'}" must contain test/local/dev/isolated to confirm non-production target.`,
      };
    }
  }

  return { allowed: true };
}

export function assertNotProductionDatabase(scriptName: string): void {
  const result = validateIsolatedTestDatabaseEnv(process.env);
  if (!result.allowed) {
    console.error(`[SAFE-DB-GUARD] BLOCKED "${scriptName}": ${result.reason}`);
    console.error(
      '[SAFE-DB-GUARD] To run against an isolated test DB, pass:\n' +
      '  ALLOW_NON_PROD_DB_MUTATION=YES_ISOLATED_TEST_DB DATABASE_URL=postgresql://postgres@127.0.0.1:5434/pulse_test'
    );
    process.exit(1);
  }
}
