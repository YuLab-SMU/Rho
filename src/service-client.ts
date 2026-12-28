import path from 'node:path';
import { RhoClient } from './client.js';
import { foundationPaths } from './foundation.js';

export async function serviceClient(connection?: string) {
  // Management commands can change the service. Never redirect an explicit target.
  const stateDir = process.env.RHO_STATE_DIR;
  if (connection !== undefined && !connection.trim()) {
    throw new Error('--connection requires a non-empty file path.');
  }
  if (connection === undefined && stateDir !== undefined && !stateDir.trim()) {
    throw new Error('RHO_STATE_DIR requires a non-empty directory path.');
  }
  const { state, home } = foundationPaths();
  const discover = connection === undefined && stateDir === undefined;
  const candidates = [connection === undefined ? path.join(state, 'connection.json') : path.resolve(connection)];
  if (discover) candidates.push(path.join(home, 'Rho', 'state', 'connection.json'));
  for (const file of candidates) {
    try { return await RhoClient.fromFile(file); }
    catch (error) {
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOENT') throw error;
    }
  }
  const hint = discover
    ? 'Start Rho with "rho --open --background" or pass --connection <file>.'
    : 'Check the selected path or pass --connection <file>.';
  throw new Error(`No Rho service connection found (looked for ${candidates.join(' and ')}). ${hint}`);
}
