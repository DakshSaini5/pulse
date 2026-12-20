import { validateIsolatedTestDatabaseEnv } from '../src/utils/safeDbGuard';

describe('Permanent fail-closed database safety guard', () => {
  it('blocks missing opt-in flag', () => {
    const res = validateIsolatedTestDatabaseEnv({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://postgres@127.0.0.1:5434/pulse_test',
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toMatch(/ALLOW_NON_PROD_DB_MUTATION/);
  });

  it('blocks NODE_ENV=production even with opt-in and local URL', () => {
    const res = validateIsolatedTestDatabaseEnv({
      NODE_ENV: 'production',
      ALLOW_NON_PROD_DB_MUTATION: 'YES_ISOLATED_TEST_DB',
      DATABASE_URL: 'postgresql://postgres@127.0.0.1:5434/pulse_test',
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toMatch(/production/i);
  });

  it('blocks Supabase / pooler production URLs even with opt-in', () => {
    const res = validateIsolatedTestDatabaseEnv({
      NODE_ENV: 'test',
      ALLOW_NON_PROD_DB_MUTATION: 'YES_ISOLATED_TEST_DB',
      DATABASE_URL: 'postgresql://postgres.obaagggmiliudomvvfab:pw@aws-1-ap-south-1.pooler.supabase.com:6543/postgres',
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toMatch(/production\/cloud/i);
  });

  it('blocks Railway internal or public hosts even with opt-in', () => {
    const res = validateIsolatedTestDatabaseEnv({
      NODE_ENV: 'test',
      ALLOW_NON_PROD_DB_MUTATION: 'YES_ISOLATED_TEST_DB',
      DIRECT_URL: 'postgresql://postgres:pw@postgres.railway.internal:5432/pulse_test',
    });
    expect(res.allowed).toBe(false);
  });

  it('blocks local DB whose name lacks test/local/dev/isolated', () => {
    const res = validateIsolatedTestDatabaseEnv({
      NODE_ENV: 'test',
      ALLOW_NON_PROD_DB_MUTATION: 'YES_ISOLATED_TEST_DB',
      DATABASE_URL: 'postgresql://postgres@127.0.0.1:5434/postgres',
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toMatch(/test\/local\/dev\/isolated/i);
  });

  it('blocks when DIRECT_URL points to production even if DATABASE_URL is local', () => {
    const res = validateIsolatedTestDatabaseEnv({
      NODE_ENV: 'test',
      ALLOW_NON_PROD_DB_MUTATION: 'YES_ISOLATED_TEST_DB',
      DATABASE_URL: 'postgresql://postgres@127.0.0.1:5434/pulse_test',
      DIRECT_URL: 'postgresql://postgres:pw@aws-1-ap-south-1.pooler.supabase.com:5432/postgres',
    });
    expect(res.allowed).toBe(false);
  });

  it('neutralizes dotenv.config() inside Jest so backend/.env cannot be loaded', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const dotenv = require('dotenv');
    const loaded = dotenv.config({ path: '/nonexistent/.env' });
    expect(loaded).toEqual({ parsed: {} });
  });

  it('allows explicit isolated local test DB', () => {
    const res = validateIsolatedTestDatabaseEnv({
      NODE_ENV: 'test',
      ALLOW_NON_PROD_DB_MUTATION: 'YES_ISOLATED_TEST_DB',
      DATABASE_URL: 'postgresql://postgres@127.0.0.1:5434/pulse_test',
      DIRECT_URL: 'postgresql://postgres@127.0.0.1:5434/pulse_test',
    });
    expect(res.allowed).toBe(true);
  });
});
