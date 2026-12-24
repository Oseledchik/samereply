export function createLoginItem({
  app,
  platform = process.platform,
  appStore = false,
  execPath = process.execPath,
} = {}) {
  const supportedPlatform = platform === 'darwin' || platform === 'win32';
  const hasApi = typeof app?.getLoginItemSettings === 'function' && typeof app?.setLoginItemSettings === 'function';
  const options = platform === 'darwin' && appStore
    ? { type: 'mainAppService' }
    : platform === 'win32' && execPath
      ? { path: execPath, args: [] }
      : undefined;

  function get() {
    if (!supportedPlatform || !hasApi) {
      return { supported: false, enabled: false, status: 'unavailable' };
    }
    try {
      const raw = options ? app.getLoginItemSettings(options) : app.getLoginItemSettings();
      const enabled = Boolean(raw?.openAtLogin);
      const status = raw?.status === 'requires-approval'
        ? 'requires-approval'
        : enabled
            ? 'enabled'
            : 'disabled';
      return { supported: status !== 'unavailable', enabled, status };
    } catch {
      return { supported: false, enabled: false, status: 'unavailable' };
    }
  }

  function set(enabled) {
    if (!supportedPlatform || !hasApi) {
      return { supported: false, enabled: false, status: 'unavailable' };
    }
    try {
      app.setLoginItemSettings({ openAtLogin: Boolean(enabled), ...(options || {}) });
    } catch {
      throw new Error('Не удалось изменить настройку автозапуска.');
    }
    // macOS answers 'not-found' until the first registration, so only the result tells whether it works.
    const state = get();
    if (enabled && !state.enabled && state.status !== 'requires-approval') {
      throw new Error('Не удалось изменить настройку автозапуска.');
    }
    return state;
  }

  return { get, set };
}
