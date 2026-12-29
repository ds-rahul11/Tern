#!/usr/bin/env node
// Tern: start the local server and open the app in the browser.
const major = Number(process.versions.node.split('.')[0]);
if (major < 18) {
  console.error(`Tern needs Node.js 18 or newer (found ${process.versions.node}).`);
  process.exit(1);
}
const { main } = await import('./server/main.js');
await main(process.argv.slice(2));
