import { app } from 'electron';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';

if (!process.env.DIALOG_DESKTOP_TEST_ROOT) throw new Error('Temporary desktop profile required');

Object.assign(ImapFlow.prototype,{
  async connect() {},
  async mailboxOpen() { return { uidValidity:7n, uidNext:10 }; },
  async logout() {},
});
app.testMail = { attempts:0, ...Promise.withResolvers() };
nodemailer.createTransport = () => ({
  async verify() {},
  async sendMail({to}) {
    app.testMail.attempts++;
    const result = await app.testMail.promise;
    if (result === 'refused') throw Object.assign(new Error('Test refusal'),{code:'EENVELOPE',responseCode:550});
    if (result === 'lost') throw Object.assign(new Error('Test connection lost'),{code:'ESOCKET'});
    return { accepted:[to] };
  },
});

await import('../desktop.mjs');
