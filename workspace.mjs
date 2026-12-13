import { backup, DatabaseSync } from 'node:sqlite';
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openStore } from './store.mjs';
import { readSecret, writeSecret } from './credentials.mjs';
import { readEmailPosition } from './email-position.mjs';

const archiveId = 0x444c4f47;
const tables = ['lanes','contacts','messages','files','message_files','draft_translations'];
const preferenceNames = "'language_preferences','board_layout','interface_locale'";

export const workspaceFile = profile => join(profile,'Workspace','dialog.sqlite');

export async function snapshotWorkspace(source, target) {
  const db = new DatabaseSync(source, { readOnly:true });
  try { await backup(db,target); }
  finally { db.close(); }
}

function checkedTables(db) {
  return new Set(db.prepare("SELECT name FROM pragma_table_list WHERE schema='imported' AND type='table'").all().map(row => row.name));
}

function copyBusiness(source, target, mode) {
  const exporting = mode === 'export';
  // Rebuild into our schema; no tables, objects or credential settings come from the file.
  openStore(target).close();
  const db = new DatabaseSync(target);
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;');
    db.prepare('ATTACH DATABASE ? AS imported').run(source);
    if (!exporting && (db.prepare('PRAGMA imported.application_id').get().application_id !== archiveId ||
        db.prepare('PRAGMA imported.user_version').get().user_version !== 1)) throw new Error('Это не резервная копия SameReply.');
    const importedTables = checkedTables(db);
    if (![...tables,'settings'].every(table => importedTables.has(table))) throw new Error('Резервная копия неполная.');
    const copied = importedTables.has('address_book') ? [...tables,'address_book'] : tables;
    db.exec('BEGIN IMMEDIATE');
    try {
      // Restoring older history must not opt a protected conversation back into AI.
      if (mode === 'restore') db.exec(`CREATE TEMP TABLE locked_chats AS
        SELECT id,number,email,group_jid FROM main.contacts WHERE ai_locked=1;
        INSERT OR IGNORE INTO main.settings(name,value)
          SELECT 'restore_lock:' || address,'1' FROM (
            SELECT number AS address FROM locked_chats UNION SELECT email FROM locked_chats
            UNION SELECT group_jid FROM locked_chats
          ) WHERE address IS NOT NULL;`);
      db.exec('DELETE FROM main.address_book');
      for (const table of [...tables].reverse()) db.exec(`DELETE FROM main.${table}`);
      for (const table of copied) {
        const columns = db.prepare(`PRAGMA main.table_info(${table})`).all();
        const imported = new Set(db.prepare(`PRAGMA imported.table_info(${table})`).all().map(c => c.name));
        const missing = columns.filter(c => !imported.has(c.name));
        if (missing.some(c => exporting || c.pk || (c.notnull && c.dflt_value === null))) {
          throw new Error('Версия резервной копии не подходит.');
        }
        // Let the current schema fill new nullable or defaulted fields; never run the archive's schema.
        const fields = columns.filter(c => imported.has(c.name)).map(c => '"' + c.name + '"').join(',');
        db.exec(`INSERT INTO main.${table} (${fields}) SELECT ${fields} FROM imported.${table}`);
      }
      // A backup can restore conversation history, but must not opt a device into translating groups.
      if (mode === 'restore') db.exec(`
        UPDATE main.contacts SET group_since=NULL WHERE group_jid IS NOT NULL;
        UPDATE main.contacts SET ai_locked=1 WHERE id IN (SELECT id FROM locked_chats)
          OR EXISTS (SELECT 1 FROM main.settings WHERE name IN (
            'restore_lock:' || contacts.number, 'restore_lock:' || contacts.email, 'restore_lock:' || contacts.group_jid));
        DELETE FROM main.settings WHERE name IN (
          SELECT 'restore_lock:' || number FROM main.contacts UNION SELECT 'restore_lock:' || email FROM main.contacts
          UNION SELECT 'restore_lock:' || group_jid FROM main.contacts);`);
      db.exec(`DELETE FROM main.settings WHERE name IN (${preferenceNames});
        INSERT INTO main.settings (name,value) SELECT name,value FROM imported.settings WHERE name IN (${preferenceNames});`);
      const setting = (schema,name) => db.prepare(`SELECT value FROM ${schema}.settings WHERE name=?`).get(name)?.value;
      const write = (name,value) => db.prepare('INSERT OR REPLACE INTO main.settings VALUES (?,?)').run(name,value);
      const readCursor = schema => readEmailPosition(setting(schema,'email_cursor'));
      if (exporting) {
        const position = readCursor('imported');
        if (position?.mailbox && !setting('imported','email_cursor_gap')) write('email_cursor',JSON.stringify(position));
      } else if (mode === 'restore' && setting('main','email_cursor')) {
        const live = readCursor('main'), saved = readCursor('imported');
        if (live?.mailbox && saved?.mailbox === live.mailbox && saved.uidValidity === live.uidValidity && saved.next <= live.next) {
          const replayUntil = Math.max(live.next,live.replayUntil || 0,saved.replayUntil || 0);
          write('email_cursor',JSON.stringify({...saved,...(replayUntil > saved.next && {replayUntil})}));
          write('email_cursor_gap','');
        } else write('email_cursor_gap','1');
      }
      if (db.prepare('PRAGMA main.foreign_key_check').get()) throw new Error('Данные резервной копии не согласованы.');
      if (exporting) db.exec(`PRAGMA main.application_id=${archiveId}; PRAGMA main.user_version=1;`);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  } finally { db.close(); }
}

export async function exportWorkspace(profile, destination) {
  const source = workspaceFile(profile);
  const scratch = mkdtempSync(join(dirname(source),'.backup-'));
  try {
    const snapshot = join(scratch,'snapshot.sqlite'), archive = join(scratch,'archive.sqlite');
    await snapshotWorkspace(source,snapshot);
    copyBusiness(snapshot,archive,'export');
    copyFileSync(archive,destination,constants.COPYFILE_EXCL);
  } finally { rmSync(scratch,{ recursive:true, force:true }); }
}

export async function restoreWorkspace(profile, archive) {
  const target = workspaceFile(profile);
  const scratch = mkdtempSync(join(dirname(target),'.restore-'));
  let recovery;
  try {
    const candidate = join(scratch,'archive.sqlite');
    const stats = lstatSync(archive);
    if (!stats.isFile()) throw new Error('Выбери файл резервной копии SameReply.');
    copyFileSync(archive,candidate);
    // Validate the chosen file in a disposable DB before making a recovery point or writing live data.
    copyBusiness(candidate,join(scratch,'verified.sqlite'));
    const recoveryDir = mkdtempSync(join(profile,'До-восстановления-'));
    recovery = join(recoveryDir,'Workspace.dialog-backup');
    await exportWorkspace(profile,recovery);
    copyBusiness(candidate,target,'restore');
    return recovery;
  } finally { rmSync(scratch,{ recursive:true, force:true }); }
}

export async function prepareWorkspace(profile, legacy, codec) {
  if (existsSync(profile)) {
    if (!existsSync(workspaceFile(profile))) throw new Error('Рабочая папка уже существует, но база не найдена. Ничего не перезаписано.');
    return;
  }
  mkdirSync(dirname(profile),{ recursive:true, mode:0o700 });
  const stage = mkdtempSync(join(dirname(profile),'.profile-'));
  try {
    const workspace = dirname(workspaceFile(stage));
    const connections = join(stage,'Connections');
    mkdirSync(workspace,{ mode:0o700 });
    mkdirSync(connections,{ mode:0o700 });
    const original = legacy && join(legacy,'dialog.sqlite');
    const migrating = original && existsSync(original);
    if (migrating) {
      await snapshotWorkspace(original,workspaceFile(stage));
      const moveSecret = (from,to) => {
        if (lstatSync(from).isFile()) writeSecret(to,readSecret(from),codec);
      };
      for (const name of ['email.json','openai-translation.json']) {
        const from = join(legacy,name);
        if (existsSync(from)) moveSecret(from,join(connections,name));
      }
      const wa = join(legacy,'whatsapp'), newWa = join(connections,'whatsapp');
      if (existsSync(join(wa,'creds.json'))) {
        mkdirSync(newWa,{ mode:0o700 });
        for (const entry of readdirSync(wa,{ withFileTypes:true })) {
          if (entry.isFile() && /^[^/\\:]+\.json$/.test(entry.name)) moveSecret(join(wa,entry.name),join(newWa,entry.name));
        }
      }
    }
    const store = openStore(workspaceFile(stage));
    if (!migrating) store.setSetting('guide_state','welcome');
    // Legacy Codex device sign-in uses its own unencrypted CLI directory; do not clone it.
    if (store.authSource() === 'device') store.setCodexConfigured(false);
    store.close();
    renameSync(stage,profile);
  } finally { rmSync(stage,{ recursive:true, force:true }); }
}
