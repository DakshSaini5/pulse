/**
 * Global fail-closed Jest setup guard.
 * Runs BEFORE any test file imports dotenv.config() or PrismaClient.
 *
 * 1. Validates explicit isolated test DB env BEFORE tests execute.
 * 2. Prevents dotenv.config() from loading backend/.env and silently overriding
 *    or falling back to production credentials during automated tests.
 */
import { validateIsolatedTestDatabaseEnv } from '../src/utils/safeDbGuard';

// Snapshot explicitly provided env before any test file runs
const check = validateIsolatedTestDatabaseEnv(process.env);
if (!check.allowed) {
  throw new Error(
    `[JEST-SAFE-DB-GUARD] BLOCKED automated test execution: ${check.reason}\n` +
      'Automated tests must explicitly target an isolated local test database:\n' +
      '  NODE_ENV=test ALLOW_NON_PROD_DB_MUTATION=YES_ISOLATED_TEST_DB \\\n' +
      '  DATABASE_URL=postgresql://postgres@127.0.0.1:5434/pulse_test \\\n' +
      '  DIRECT_URL=postgresql://postgres@127.0.0.1:5434/pulse_test \\\n' +
      '  npx jest --runInBand'
  );
}

// Explicitly neutralize dotenv.config() so no imported route/service can load backend/.env
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const dotenv = require('dotenv');
  if (dotenv && typeof dotenv.config === 'function') {
    dotenv.config = () => ({ parsed: {} });
  }
} catch {
  // dotenv not installed in this environment
}
