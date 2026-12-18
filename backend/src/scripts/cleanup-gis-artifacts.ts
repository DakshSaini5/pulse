import { PrismaClient } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import { isConfirmedGisArtifact } from '../services/hospitalIntegrity';
import { assertNotProductionDatabase } from '../utils/safeDbGuard';

const EXECUTE = process.argv.includes('--execute');
const ROLLBACK_ARG = process.argv.find((a) => a.startsWith('--rollback='));
if (EXECUTE || ROLLBACK_ARG) {
  assertNotProductionDatabase('cleanup-gis-artifacts.ts');
}
const prisma = new PrismaClient();

async function rollbackFromSnapshot(snapshotPath: string) {
  const raw = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  const hospitals = raw.hospitals || [];
  let restored = 0;
  await prisma.$transaction(async (tx) => {
    for (const h of hospitals) {
      await tx.hospital.upsert({
        where: { id: h.id },
        update: {},
        create: h,
      });
      restored++;
    }
  });
  console.log(`Rollback complete: restored ${restored} hospital records from ${snapshotPath}`);
}

async function main() {
  if (ROLLBACK_ARG) {
    const file = ROLLBACK_ARG.split('=')[1];
    await rollbackFromSnapshot(file);
    return;
  }

  // Non-destructive candidate scan using naming regex, then multi-signal isConfirmedGisArtifact check
  const candidates = await prisma.hospital.findMany({
    where: {
      OR: [
        { name: { contains: 'boundary', mode: 'insensitive' } },
        { name: { contains: 'parking', mode: 'insensitive' } },
        { name: { contains: 'gate', mode: 'insensitive' } },
      ],
    },
    select: {
      id: true,
      name: true,
      address: true,
      latitude: true,
      longitude: true,
      rating: true,
      phone: true,
      website: true,
      workingHours: true,
      emergencyAvailable: true,
      externalId: true,
      recommendationScore: true,
      createdAt: true,
    },
  });

  const confirmedArtifacts: typeof candidates = [];
  for (const c of candidates) {
    if (!isConfirmedGisArtifact(c)) continue;
    const [savedCount, reviewCount] = await Promise.all([
      prisma.savedHospital.count({ where: { hospitalId: c.id } }),
      prisma.hospitalReview.count({ where: { hospitalId: c.id } }),
    ]);
    // Preserve any record referenced by user bookmarks or reviews
    if (savedCount > 0 || reviewCount > 0) {
      console.log(`Skipping artifact "${c.name}" (${c.id}) due to user references (saved=${savedCount}, reviews=${reviewCount})`);
      continue;
    }
    confirmedArtifacts.push(c);
  }

  console.log(`[DRY_RUN=${!EXECUTE}] Scanned ${candidates.length} candidates -> ${confirmedArtifacts.length} confirmed unreferenced GIS artifacts.`);

  if (!EXECUTE || confirmedArtifacts.length === 0) {
    return;
  }

  const snapshotDir = path.join(process.cwd(), 'logs');
  fs.mkdirSync(snapshotDir, { recursive: true });
  const snapshotPath = path.join(snapshotDir, `gis-cleanup-snapshot-${Date.now()}.json`);
  fs.writeFileSync(snapshotPath, JSON.stringify({ createdAt: new Date().toISOString(), hospitals: confirmedArtifacts }, null, 2), 'utf8');

  const ids = confirmedArtifacts.map((a) => a.id);
  const deleted = await prisma.$transaction(async (tx) => {
    return tx.hospital.deleteMany({ where: { id: { in: ids } } });
  });

  console.log(`Deleted ${deleted.count} confirmed GIS artifacts. Snapshot saved for rollback: ${snapshotPath}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
