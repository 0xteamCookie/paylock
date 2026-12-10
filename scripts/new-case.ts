// Generate one case folder: npm run new-case -- --seed 7 [--hard kind[,kind]] --out cases/x
import { parseArgs } from 'node:util';
import path from 'node:path';
import { generateCase } from './lib/gen/index.js';
import { EXTRA_KINDS, HARD_KINDS } from './lib/gen/hard.js';

const { values } = parseArgs({
  options: {
    seed: { type: 'string' },
    hard: { type: 'string', multiple: true },
    out: { type: 'string' },
    id: { type: 'string' },
    size: { type: 'string' },
    quirks: { type: 'boolean' },
    'no-foreign': { type: 'boolean' },
    style: { type: 'string' },
    'held-out': { type: 'boolean' },
    help: { type: 'boolean' },
  },
});

if (values.help || !values.out || values.seed === undefined) {
  console.log(
    'usage: npm run new-case -- --seed 7 [--hard kind[,kind]] --out cases/x [--id name] [--size 10] [--quirks] [--no-foreign] [--style plain|indian|intl] [--held-out]\n' +
      `hard kinds: ${HARD_KINDS.join(', ')}\nextra kinds: ${EXTRA_KINDS.join(', ')}`,
  );
  process.exit(values.help ? 0 : 1);
}

const out = path.resolve(values.out);
const exp = await generateCase(
  {
    seed: Number(values.seed),
    caseId: values.id ?? path.basename(out),
    hard: (values.hard ?? []).flatMap((h) => h.split(',')).filter(Boolean),
    size: values.size ? Number(values.size) : undefined,
    quirks: values.quirks,
    foreign: !values['no-foreign'],
    style: (values.style as 'plain' | 'indian' | 'intl' | undefined) ?? undefined,
    heldOut: values['held-out'],
  },
  out,
);
const counts = exp.expected.reduce<Record<string, number>>((m, r) => ((m[r.decision] = (m[r.decision] ?? 0) + 1), m), {});
console.log(`wrote ${out}: ${exp.expected.length} payments`, counts);
