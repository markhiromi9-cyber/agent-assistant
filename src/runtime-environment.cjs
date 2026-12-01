'use strict';
const path = require('node:path');
const { environmentValue } = require('./antigravity-cli.cjs');

const OVERRIDES = Object.freeze([
  ['ANTIGRAVITY_HOME', '--antigravity-home='],
  ['ANTIGRAVITY_MAID_CLI_PATH', '--antigravity-cli='],
]);
function checked(value) {
  if (typeof value !== 'string' || !value || /[\0\r\n]/.test(value)) throw new TypeError('Invalid runtime path override');
  return value;
}
function runtimeEnvironmentArguments(args = [], env = process.env, platform = process.platform) {
  if (!Array.isArray(args) || args.some(value => typeof value !== 'string')) throw new TypeError('Invalid runtime arguments');
  const result = [...args];
  for (const [key, flag] of OVERRIDES) {
    const override = environmentValue(env, key, platform);
    if (result.some(value => value.startsWith(flag)) || override === undefined || override === '') continue;
    let value = checked(override);
    if (key === 'ANTIGRAVITY_HOME' || /[\\/]/.test(value)) value = path.resolve(value);
    result.push(flag + value);
  }
  return result;
}
function applyRuntimeEnvironmentArguments(args = [], env = process.env) {
  for (const [key, flag] of OVERRIDES) {
    const argument = args.find(value => typeof value === 'string' && value.startsWith(flag));
    if (argument !== undefined) env[key] = checked(argument.slice(flag.length));
  }
  return env;
}

module.exports = { runtimeEnvironmentArguments, applyRuntimeEnvironmentArguments };
