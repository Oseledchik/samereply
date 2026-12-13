import { randomUUID } from 'node:crypto';
import { fail } from './store.mjs';

// A ticket grants one attempt for one revision. The server never sends on its
// own: the visible composer must still be present when the clock reaches zero.
export function createSendGate(store, { request, today, clock = () => performance.now() }) {
  const count = store.trackDailySends(today);
  let waiting, shopping = false;
  const remaining = ticket => Math.max(0,Math.ceil(ticket.deadline-clock()));
  const expired = () => fail(409,'Отправка отменена. Черновик сохранён.');
  const describe = ticket => ({ ticket:ticket.key, remaining:remaining(ticket) });
  const call = async operation => {
    try { return await request(operation); }
    catch { return { status:'unavailable',owned:false }; }
  };
  return {
    async check(row,key,route) {
      if (shopping) throw fail(409,'Дождись ответа App Store.');
      if (key != null) {
        if (!waiting || waiting.key !== key || waiting.id !== row.id || waiting.revision !== row.revision) throw expired();
        if (remaining(waiting)) return describe(waiting);
        const approved = waiting.route;
        waiting = undefined;
        if (approved?.address !== route?.address || approved?.channel !== route?.channel) throw expired();
        return { approved };
      }
      waiting = undefined;
      if (count() < 15 || (await call('access')).owned === true) return;
      if (shopping) throw fail(409,'Дождись ответа App Store.');
      waiting = { id:row.id, revision:row.revision, route, key:randomUUID(), deadline:clock()+10_000 };
      return describe(waiting);
    },
    cancel(key) {
      if (waiting?.key === key) waiting = undefined;
    },
    async purchase(operation,key) {
      if (operation === 'product') return call(operation);
      if (!['buy','restore','redeem'].includes(operation)) throw fail(404,'Действие недоступно.');
      if (shopping) throw fail(409,'Дождись ответа App Store.');
      // Settings can be opened after the previous window was reloaded.
      if (key === undefined) waiting = undefined;
      const ticket = waiting;
      if (key !== ticket?.key) throw expired();
      const left = ticket && remaining(ticket);
      shopping = true;
      try {
        const result = await call(operation);
        return ticket ? { ...result, remaining:left } : result;
      } finally {
        if (ticket) ticket.deadline = clock()+left;
        shopping = false;
      }
    },
  };
}
