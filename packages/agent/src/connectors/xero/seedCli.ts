// npm run xero:seed | xero:reset-seed
import { loadEnv } from '../../env.js';
import { XeroError } from './config.js';
import { makeClient } from './routes.js';
import { resetSeed, seedXero } from './seed.js';

loadEnv();
const cmd = process.argv[2];
try {
  if (cmd !== 'seed' && cmd !== 'reset') throw new XeroError('Usage: seedCli.ts seed|reset', 'http');
  const log = (l: string) => console.log(l);
  const client = makeClient();
  if (!client.store.read()) throw new XeroError('Xero is not connected. Start the API, open /connect/xero in a browser and sign in first.', 'not_connected');
  console.log(JSON.stringify(cmd === 'seed' ? await seedXero(client, { log }) : await resetSeed(client, { log })));
} catch (e) {
  console.error(e instanceof XeroError ? e.message : 'The Xero request failed.');
  process.exit(1);
}
