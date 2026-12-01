'use strict';

// Configures or removes the official Antigravity CLI (`agy`) statusLine real-time quota bridge.
const path = require('node:path');
const { prepareDataHome } = require('../src/data-home.cjs');
const { installStatusline, uninstallStatusline } = require('../src/statusline-config.cjs');

const dataDir = prepareDataHome();
const sourceBridge = path.join(__dirname, '..', 'plugins', 'antigravity-maid-widget', 'statusline-bridge.cjs');

if (process.argv.includes('--uninstall')) {
  const result = uninstallStatusline({ dataDir });
  console.log('Removed Antigravity CLI statusLine bridge from:', result.settingsFile);
} else {
  const result = installStatusline({ sourceBridge, dataDir });
  console.log('Configured official Antigravity CLI statusLine real-time quota bridge!');
  console.log('  Bridge script:', result.bridgePath);
  console.log('  CLI settings: ', result.settingsFile);
  console.log('  agy detected: ', result.cliFound ? result.cliPath : 'Not installed yet (install via: irm https://antigravity.google/cli/install.ps1 | iex)');
  console.log('Start `agy` in your terminal to stream 100% exact official server quota into the widget.');
}
