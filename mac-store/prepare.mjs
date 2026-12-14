// Offline preflight only. No keychain access, signing, installation or network operations.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [bundle, team = 'TEAM_ID'] = process.argv.slice(2);
assert.ok(bundle && /^SameReply-[\d.]+-mac-arm64-AppStore\.app$/.test(bundle.split('/').pop()),
  'Pass the separate Mac App Store build, not an installed app');
assert.match(team,/^(TEAM_ID|[A-Z0-9]{10})$/);
const app = resolve(bundle), contents = join(app,'Contents'), resources = join(contents,'Resources');
const runtime = join(resources,'app'), id = 'app.samereply.store';
const json = path => JSON.parse(readFileSync(join(runtime,path),'utf8'));
const info = dir => JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',join(dir,'Info.plist')]));
const pkg = json('package.json'), main = info(contents);
assert.equal(main.CFBundleIdentifier,id);
assert.equal(pkg.distribution,'mac-app-store');
assert.equal(pkg.voiceEngine,'whisper.cpp');
assert.equal(main.CFBundleShortVersionString,pkg.version);
assert.ok(main.NSMicrophoneUsageDescription?.trim());
assert.match(main.CFBundleVersion,/^[1-9]\d{0,3}$/);
assert.equal(main.NSAppTransportSecurity?.NSAllowsArbitraryLoads,undefined);
assert.equal(main.LSApplicationCategoryType,'public.app-category.social-networking');
execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',app]);
const arch = file => execFileSync('/usr/bin/lipo',['-archs',file],{encoding:'utf8'}).trim();
assert.equal(arch(join(contents,'MacOS','SameReply')),'arm64');
for (const name of ['whisper-cli','voice-decode']) {
  const file = join(contents,'Helpers',name);
  assert.equal(arch(file),'arm64');
  const version = execFileSync('xcrun',['vtool','-show-build',file],{encoding:'utf8'}).match(/minos\s+(\S+)/)?.[1];
  assert.ok(version && version.localeCompare(main.LSMinimumSystemVersion,'en',{numeric:true}) <= 0,
    name+' requires macOS '+version+', app targets '+main.LSMinimumSystemVersion);
}
for (const name of ['vad.bin','whisper-LICENSE','silero-LICENSE','ffmpeg-LICENSE'])
  assert.ok(existsSync(join(resources,'voice',name)),name);
const frameworks = join(contents,'Frameworks');
const helpers = readdirSync(frameworks).filter(n => n.endsWith('.app'));
assert.ok(helpers.length);
const ids = new Set();
for (const name of helpers) {
  const helper = info(join(frameworks,name,'Contents'));
  assert.ok(helper.CFBundleIdentifier.startsWith(id+'.helper'));
  ids.add(helper.CFBundleIdentifier);
  assert.equal(helper.CFBundleVersion,main.CFBundleVersion);
  assert.equal(helper.CFBundleShortVersionString,pkg.version);
}
assert.equal(ids.size,helpers.length);
for (const path of ['SameReplyStore.node','LICENSE','THIRD_PARTY_NOTICES.md','public/fonts/nunito-OFL.txt',
  '../LICENSE.electron.txt','../LICENSES.chromium.html']) assert.ok(existsSync(join(runtime,path)),path);
for (const path of ['data','Workspace','Connections','Voice','.git','../default_app.asar'])
  assert.ok(!existsSync(join(runtime,path)),path);
// Electron framework aliases point to Versions/A. Count each physical file once.
function* physicalFiles(dir = '') {
  for (const entry of readdirSync(join(contents,dir),{withFileTypes:true})) {
    const path = join(dir,entry.name);
    if (entry.isDirectory()) yield* physicalFiles(path);
    else if (entry.isFile()) yield path;
  }
}
const files = [...physicalFiles()];
const privateFiles = files.filter(path => /(?:^|\/)\.env(?:\.|$)|\.(?:storekit|sqlite(?:-shm|-wal)?|dialog-backup|pem|p12|key|provisionprofile)$/i.test(path));
assert.deepEqual(privateFiles,[]);
const native = files.filter(path => /\.(node|dylib)$/.test(path)).sort();
for (const path of native) assert.ok(arch(join(contents,path)).split(' ').includes('arm64'),path);

const installed = json('node_modules/.package-lock.json').packages;
const dependencies = Object.keys(installed).sort().map(path => {
  const metadata = json(path+'/package.json');
  assert.equal(metadata.version,installed[path].version,path);
  const directory = readdirSync(join(runtime,path));
  const notices = directory.filter(n => /^(license|licence|notice|copying|third.party)/i.test(n));
  if (!notices.length) {
    const readme = directory.find(n => /^readme\.md$/i.test(n));
    if (readme && /licen[cs]e|copyright/i.test(readFileSync(join(runtime,path,readme),'utf8'))) notices.push(readme);
  }
  return {path,name:metadata.name,version:metadata.version,license:installed[path].license ?? null,notices};
});
const destination = join(app,'..',team === 'TEAM_ID' ? 'Preflight' : 'SigningInputs');
mkdirSync(destination);
const write = (name,data) => writeFileSync(join(destination,name),data,{flag:'wx'});
const xml = values => execFileSync('/usr/bin/plutil',['-convert','xml1','-o','-','-'],{input:JSON.stringify(values)});
const suffix = team === 'TEAM_ID' ? '.template' : '';
write('app'+suffix+'.plist',xml({
  'com.apple.security.app-sandbox':true,
  'com.apple.security.application-groups':[team+'.'+id],
  'com.apple.security.network.client':true,
  'com.apple.security.network.server':true,
  'com.apple.security.device.audio-input':true,
  'com.apple.security.files.user-selected.read-write':true,
  // Claude Code's launcher is a link to the installed version. No provider account directories.
  'com.apple.security.temporary-exception.files.home-relative-path.read-only':[
    '/.local/bin/agy', '/.local/bin/claude', '/.local/share/claude/versions/',
    '/.local/bin/codex', '/.codex/packages/standalone/releases/',
  ],
}));
write('child'+suffix+'.plist',xml({'com.apple.security.app-sandbox':true,'com.apple.security.inherit':true}));
write('inventory.json',JSON.stringify({bundle:id,version:pkg.version,build:main.CFBundleVersion,
  electron:pkg.devDependencies.electron,helpers:[...ids],native,dependencies},null,2)+'\n');
console.log('Preflight passed:',helpers.length,'helpers,',native.length,'native libraries,',dependencies.length,'npm packages.');
console.log('Output:',destination);
for (const p of dependencies) if (!p.license || !p.notices.length) console.warn('Review license manually:',p.name);
console.log('Not signed for distribution. Verify the team, profile, ElectronTeamID and sandbox before shipping.');
