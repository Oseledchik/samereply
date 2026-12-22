export function registerPhonePairingIpc({ ipc, trusted, phonePairing, loginItem }) {
  const handle = (channel, run) => ipc.handle(channel, (event, ...args) => {
    trusted(event);
    return run(...args);
  });

  handle('phone-pairing:status', () => phonePairing.status());
  handle('phone-pairing:create-invite', () => phonePairing.createInvite());
  handle('phone-pairing:cancel-invite', () => phonePairing.cancelInvite());
  handle('phone-pairing:approve', name => phonePairing.approveCandidate(typeof name === 'string' ? name : undefined));
  handle('phone-pairing:reject', () => phonePairing.rejectCandidate());
  handle('phone-pairing:forget', id => phonePairing.forgetDevice(typeof id === 'string' ? id : ''));
  handle('login-item:get', () => loginItem.get());
  handle('login-item:set', enabled => loginItem.set(enabled === true));
}

export function bindPhonePairingPowerEvents({ powerMonitor, phonePairing }) {
  const onPause = () => phonePairing.pause();
  const onResume = () => phonePairing.resume();
  powerMonitor.on('suspend', onPause);
  powerMonitor.on('lock-screen', onPause);
  powerMonitor.on('resume', onResume);
  powerMonitor.on('unlock-screen', onResume);
  return () => {
    powerMonitor.removeListener?.('suspend', onPause);
    powerMonitor.removeListener?.('lock-screen', onPause);
    powerMonitor.removeListener?.('resume', onResume);
    powerMonitor.removeListener?.('unlock-screen', onResume);
  };
}
