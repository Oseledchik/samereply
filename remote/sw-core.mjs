// Pure helpers used by the phone page.
export function detectDeviceInfo(userAgent = '') {
  const ua = String(userAgent || '');
  if (/iPhone/i.test(ua)) return { deviceType: 'iphone', deviceName: 'iPhone' };
  if (/iPad/i.test(ua)) return { deviceType: 'phone', deviceName: 'iPad' };
  if (/Android/i.test(ua)) return { deviceType: 'android', deviceName: 'Android' };
  return { deviceType: 'phone', deviceName: 'Телефон' };
}

// iOS keeps the Home Screen icon's storage apart from Safari, so a pair made in Safari is invisible to the icon.
export function needsHomeScreenHint({ userAgent = '', maxTouchPoints = 0, standalone = false, hasPairing = false } = {}) {
  const apple = /iPhone|iPad/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1);
  return apple && !standalone && !hasPairing;
}

export function formatVerificationCode(code) {
  return String(code || '').replace(/^(\d{3})(\d{3})$/, '$1 $2');
}
