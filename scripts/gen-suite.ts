// Regenerates every sample week and eval case from the fixed list in scripts/lib/suite.ts.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateCase } from './lib/gen/index.js';
import { SUITE } from './lib/suite.js';
import { writeXlsxSample } from './lib/xlsxSample.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const only = process.argv[2];
for (const e of SUITE) {
  if (only && !e.dir.includes(only)) continue;
  const { dir, ...opts } = e;
  const exp = await generateCase(opts, path.join(root, dir));
  const c = exp.expected.reduce<Record<string, number>>((m, r) => ((m[r.decision] = (m[r.decision] ?? 0) + 1), m), {});
  console.log(`${dir.padEnd(24)} ${String(exp.expected.length).padStart(2)} payments  ${JSON.stringify(c)}`);
}

if (!only || 'samples/fraud-week-xlsx'.includes(only) || 'samples/fraud-week'.includes(only)) {
  await writeXlsxSample(path.join(root, 'samples/fraud-week'), path.join(root, 'samples/fraud-week-xlsx'), 'fraud-week-xlsx');
  console.log('samples/fraud-week-xlsx  xlsx copy of samples/fraud-week');
}
