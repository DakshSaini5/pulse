#!/usr/bin/env node
/**
 * CI / pre-build integrity check: fails if any tracked Git file is unexpectedly 0 bytes.
 */
import { execSync } from 'child_process';
import fs from 'fs';

const files = execSync('git ls-files -z', { encoding: 'utf8' }).split('\0').filter(Boolean);
const empty = [];
for (const f of files) {
  try {
    const st = fs.statSync(f);
    if (st.isFile() && st.size === 0) empty.push(f);
  } catch {
    // ignore deleted working-tree file handled by git
  }
}
if (empty.length > 0) {
  console.error('[ZERO-BYTE-GUARD] ERROR: Empty tracked files detected:', empty);
  process.exit(1);
}
console.log(`[ZERO-BYTE-GUARD] OK — ${files.length} tracked files checked, 0 empty.`);
