import { isPass, sendFeedback } from './website-license.mjs';

// Trades the App Store purchase for the signed pass the relay checks. Kept in memory:
// a phone needs the network anyway, and StoreKit remembers the purchase.
export function createApplePass({ request, http = fetch, now = Date.now, version = '', os = '', onChange }) {
  let pass, sent, queue = Promise.resolve();
  const until = () => Number(pass?.split('.')[1] ?? 0);
  async function check() {
    const { status, owned, jws } = await request('transaction');
    if (status !== 'transaction') return;
    if (!owned) { pass = sent = undefined; return; }
    if (jws === sent && until() > now() + 86400000) return;
    const response = await http('https://samereply.impria.app/api/license/apple',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{'Content-Type':'application/json'},body:JSON.stringify({transaction:jws}),
    });
    if (!response.ok) return;
    const data = await response.json();
    pass = data.status === 'valid' && isPass(data.pass) ? data.pass : undefined;
    sent = jws;
  }
  async function feedback(input) {
    const { status, owned, jws } = await request('transaction');
    // StoreKit failing to answer is not "no subscription".
    if (status !== 'transaction') return {status:'error'};
    return owned ? sendFeedback(http,input,{version,os,transaction:jws}) : {status:'license'};
  }
  return {
    feedback:input => feedback(input).catch(() => ({status:'error'})),
    pass:() => until() > now() ? pass : undefined,
    // One at a time: a check right after a purchase must not reuse an older answer.
    refresh:() => queue = queue.then(check).catch(() => {}).then(() => onChange?.()),
  };
}
