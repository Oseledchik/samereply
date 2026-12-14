import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const dev = process.argv[2] ?? '';
if (process.platform !== 'darwin' || process.arch !== 'arm64' || !/^[1-9][0-9]*$/.test(dev)) {
  throw new Error('Usage on Apple Silicon: npm run app:dev:install -- DEV_NUMBER');
}
const installed = '/Applications/SameReply.app';
const { version } = JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
const source = fileURLToPath(new URL(`../release/dev/SameReply-${version}-dev.${dev}-mac-arm64.app`,import.meta.url));
const run = (file,args) => execFileSync(file,args,{encoding:'utf8'}).trim();
const metadata = bundle => JSON.parse(readFileSync(join(bundle,'Contents/Resources/app/package.json'),'utf8'));
const bundleId = bundle => run('/usr/libexec/PlistBuddy',['-c','Print :CFBundleIdentifier',join(bundle,'Contents/Info.plist')]);
const verify = bundle => run('/usr/bin/codesign',['--verify','--deep','--strict',bundle]);
function running() {
  try { return !!run('/usr/bin/pgrep',['-f','^/Applications/SameReply[.]app/Contents/']); }
  catch (error) { if (error.status === 1) return false; throw error; }
}

if (!existsSync(source)) throw new Error(`Build dev.${dev} first: npm run app:dev -- ${dev}`);
const build = metadata(source);
if (realpathSync(installed) !== installed || bundleId(installed) !== 'app.samereply.desktop' ||
    bundleId(source) !== 'app.samereply.desktop' || build.version !== version || build.devBuild !== `dev.${dev}` ||
    !/^[0-9a-f]{40}$/.test(build.sourceRevision) ||
    run('/usr/bin/lipo',['-archs',join(source,'Contents/MacOS/SameReply')]) !== 'arm64') {
  throw new Error('Expected an installed SameReply and a matching Apple Silicon dev build.');
}
verify(source);

const stage = mkdtempSync('/Applications/.samereply-dev-');
const next = join(stage,'Next.app'), previous = join(stage,'Previous.app');
let keepPrevious = false;
try {
  run('/usr/bin/ditto',[source,next]);
  verify(next);
  if (running()) {
    run('/usr/bin/osascript',['-l','JavaScript','-e',`
      ObjC.import('AppKit');
      const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('app.samereply.desktop');
      for (let i = 0; i < apps.count; i++) {
        const app = apps.objectAtIndex(i);
        if (ObjC.unwrap(app.bundleURL.path) === '${installed}') app.terminate;
      }
    `]);
    const deadline = Date.now()+30_000;
    while (running() && Date.now() < deadline) await delay(400);
  }
  if (running()) throw new Error('SameReply did not quit. The installed app was not replaced.');
  renameSync(installed,previous);
  try {
    renameSync(next,installed);
    verify(installed);
    const current = metadata(installed);
    if (current.devBuild !== build.devBuild || current.sourceRevision !== build.sourceRevision) throw new Error('Wrong dev build installed.');
  } catch (error) {
    try {
      if (existsSync(installed)) renameSync(installed,next);
      renameSync(previous,installed);
    } catch (restoreError) {
      keepPrevious = true;
      throw new AggregateError([error,restoreError],`Previous app retained at ${previous}`);
    }
    throw error;
  }
  console.log(`Installed SameReply ${build.devBuild} (${build.sourceRevision.slice(0,7)}). The app was not launched.`);
} finally {
  if (!keepPrevious) rmSync(stage,{recursive:true,force:true});
}
