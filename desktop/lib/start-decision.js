// What to do with the port, given probePort's answer.
export function decideStart(probeResult, port) {
  if (probeResult === 'vanilla-press') return { mode: 'attach' };
  if (probeResult === 'free') return { mode: 'start' };
  return { mode: 'error', message: `Port ${port} is in use by another program.` };
}
