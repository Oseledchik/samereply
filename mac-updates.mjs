import { createUpdates } from './desktop-updates.mjs';

const base = 'https://samereply.impria.app/updates/mac-arm64';

export function createMacUpdates({current, access, native, verifyApp, http}) {
  async function prepare(selected) {
    await verifyApp();
    // Electron downloads immediately on check. Only call it after explicit consent,
    // with a version-specific feed chosen in the main process, never by the page.
    return new Promise((resolve,reject) => {
      function finish(error) {
        native.off('error',fail);
        native.off('update-not-available',fail);
        native.off('update-downloaded',done);
        if (error) reject(error);
        else resolve();
      }
      function fail() { finish(new Error('Update failed')); }
      function done() { finish(); }
      native.once('error',fail);
      native.once('update-not-available',fail);
      native.once('update-downloaded',done);
      try {
        native.setFeedURL({url:base+'/'+selected.version+'.json',serverType:'json'});
        native.checkForUpdates();
      } catch { fail(); }
    });
  }
  return createUpdates({current,access,base,http,prepare,async install(shutdown) {
    await shutdown();
    native.quitAndInstall();
  }});
}
