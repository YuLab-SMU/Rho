// Explicit initial desktop launch only. Keep --status read-only and
// never choose a replacement service on a folder open or reconnect.
import { serviceStatus, startInBackground } from './background.js';
import { foundationPaths, startupSettings } from './foundation.js';

const defaults = foundationPaths();
let result = await serviceStatus(defaults.state);
if (!result.status.running) {
  const { profile, state } = await startupSettings(defaults);
  if (process.env.RHO_PROFILE && !profile) throw new Error('Unknown Rho profile.');
  const directory = state || defaults.state;
  // Another launcher can win the race. Always verify the answering
  // service and lock after a start attempt, including a refused start.
  await startInBackground([], directory, { quiet: true });
  result = await serviceStatus(directory);
}
process.stdout.write(JSON.stringify(result) + '\n');
