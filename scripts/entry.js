// Entry point of the built versions: the app's files are embedded in the bundle.
import assets from 'tern:assets';
import { main } from '../server/main.js';

const files = new Map(Object.entries(assets).map(([name, base64]) => [name, Buffer.from(base64, 'base64')]));

main(process.argv.slice(2), { assets: async (name) => files.get(name) ?? null }).catch((e) => {
  console.error(`Tern could not start: ${e.message}`);
  process.exitCode = 1;
  // A double-clicked window would close before the message could be read.
  if (process.stdin.isTTY) {
    console.error('Press Enter to close.');
    process.stdin.once('data', () => process.exit(1));
  }
});
