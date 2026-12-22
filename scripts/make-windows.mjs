import { execFileSync } from 'node:child_process';
import { createHash, sign } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { verifyWindowsRelease, windowsPayload } from '../windows-updates.mjs';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../',import.meta.url));
const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8'}).trimEnd();
const stable = process.argv[2] === '--stable';
const dev = stable ? null : process.argv[2];
if (!stable && (!/^[1-9]\d{0,4}$/.test(dev) || Number(dev) > 65535)) throw new Error('Usage: npm run app:win or npm run app:win:dev -- NUMBER');
const revision = git('rev-parse','HEAD');
if (stable && git('status','--porcelain')) throw new Error('Commit your changes before building SameReply.');
const label = stable ? JSON.parse(git('show',revision + ':package.json')).version : 'dev.' + dev;
const destination = join(root,'release','windows',label);
if (existsSync(destination)) throw new Error('The build already exists: ' + destination);
const scratch = mkdtempSync(join(tmpdir(),'samereply-win-'));
const projectDir = join(scratch,'app');
const output = join(scratch,'out');
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const npm = (cwd,...args) => execFileSync('npm',[...args,'--ignore-scripts','--no-audit','--no-fund'],{cwd,stdio:'inherit'});

try {
  // Copy only tracked runtime sources, never the developer's profile or Mac dependencies.
  const files = git('ls-files','-z','--',':(top,glob)*.mjs',':(exclude,glob)*.test.mjs','desktop-preload.cjs',
    'package.json','package-lock.json','voice.py','agent','public','LICENSE','THIRD_PARTY_NOTICES.md','README.md',
    'remote/allowlist.mjs','remote/encoding.mjs','remote/invite.mjs','remote/pairing-session.mjs',
    'remote/protocol.mjs','remote/proxy.mjs','remote/transport.mjs').split('\0').filter(Boolean);
  let sourceRevision = revision;
  if (stable) {
    const archive = join(scratch,'runtime.tar');
    mkdirSync(projectDir);
    git('archive','--output',archive,revision,'--',...files);
    execFileSync('tar',['-xf',archive,'-C',projectDir]);
  } else {
    const source = createHash('sha256');
    for (const name of files) {
      const target = join(projectDir,name);
      mkdirSync(dirname(target),{recursive:true});
      copyFileSync(join(root,name),target);
      source.update(name).update('\0').update(sha256(target));
    }
    sourceRevision = source.digest('hex');
  }
  const metadata = require(join(projectDir,'package.json'));
  const { packages } = require(join(projectDir,'package-lock.json'));
  const electronVersion = packages['node_modules/electron'].version;
  if (electronVersion !== require('electron/package.json').version) throw new Error('Run npm ci first');
  const electronDist = await require('@electron/get').downloadArtifact({
    version:electronVersion,artifactName:'electron',platform:'win32',arch:'x64',
    checksums:require('../node_modules/electron/checksums.json'),
  });
  const expected = require('../node_modules/electron/checksums.json')['electron-v' + electronVersion + '-win32-x64.zip'];
  if (sha256(electronDist) !== expected) throw new Error('Unexpected Windows Electron archive');
  npm(projectDir,'ci','--omit=dev','--os=win32','--cpu=x64','--no-bin-links');
  // The packager omits optional peer dependencies even when npm has installed them.
  for (const name of ['sharp','@img/sharp-win32-x64','undici']) {
    metadata.dependencies[name] = packages['node_modules/' + name].version;
  }
  Object.assign(metadata,{sourceRevision,description:'SameReply',author:'Sergei Oseledchik'});
  if (!stable) Object.assign(metadata,{devBuild:label,baseRevision:revision});
  writeFileSync(join(projectDir,'package.json'),JSON.stringify(metadata,null,2));
  const icon = join(scratch,'icon.png');
  await sharp(join(projectDir,'public','samereply.svg'),{density:576}).resize(512,512).png().toFile(icon);

  // Build tooling is disposable and is never installed into the app.
  const tools = join(scratch,'tools');
  mkdirSync(tools);
  npm(tools,'install','--no-save','--package-lock=false','electron-builder@26.18.0');
  const { build, Platform, Arch } = require(join(tools,'node_modules','electron-builder'));
  const stem = 'SameReply-' + metadata.version + (stable ? '' : '-' + label) + '-win-x64';
  await build({
    projectDir, targets:Platform.WINDOWS.createTarget(['nsis','zip'],Arch.x64), publish:'never',
    config:{
      appId:'app.samereply.desktop',productName:'SameReply',electronVersion,electronDist,
      buildVersion:metadata.version + '.' + (dev ?? 0), directories:{output},
      asar:false,npmRebuild:false,publish:null,artifactName:stem + '.${ext}',
      afterPack:async ({appOutDir}) => {
        const packed = join(appOutDir,'resources','app');
        for (const name of [...files.filter(name => name !== 'package-lock.json'),
          ...Object.keys(metadata.dependencies).map(name => 'node_modules/' + name + '/package.json')]) {
          if (!existsSync(join(packed,name))) throw new Error('Missing runtime file: ' + name);
        }
        const libs = readdirSync(join(packed,'node_modules/@img/sharp-win32-x64/lib'));
        if (!libs.some(name => name.endsWith('.node')) || !libs.some(name => name.endsWith('.dll'))) {
          throw new Error('Missing Windows image libraries');
        }
      },
      win:{icon,signExecutable:false},
      nsis:{artifactName:stem + '-Setup.exe',oneClick:true,perMachine:false,runAfterFinish:false,
        deleteAppDataOnUninstall:false,differentialPackage:false},
    },
  });
  const artifacts = [stem + '-Setup.exe',stem + '.zip'];
  const sums = artifacts.map(name => sha256(join(output,name)) + '  ' + name + '\n').join('');
  let release;
  if (stable) {
    const data = readFileSync(join(output,artifacts[0]));
    const {critical,notes} = JSON.parse(git('show',revision+':scripts/windows-release.json'));
    if (typeof critical !== 'boolean' || !['ru','en','es','pt','fr'].every(k=>typeof notes?.[k] === 'string')) {
      throw new Error('Expected the Windows release notes in five languages');
    }
    release = {version:label,critical,notes,size:data.length,sha256:createHash('sha256').update(data).digest('hex')};
    const key = readFileSync(join(homedir(),'.config','samereply-release','windows-update.pem'));
    release.signature = sign(null,windowsPayload(release),key).toString('base64');
    verifyWindowsRelease(release);
  }
  mkdirSync(destination,{recursive:true});
  for (const name of artifacts) copyFileSync(join(output,name),join(destination,name));
  writeFileSync(join(destination,'SHA256SUMS.txt'),sums);
  if (release) writeFileSync(join(destination,'win-x64.json'),JSON.stringify(release,null,2)+'\n');
  console.log(destination + '\n' + sums);
} finally {
  rmSync(scratch,{recursive:true,force:true});
}
