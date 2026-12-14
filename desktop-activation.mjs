import { activationTicket } from './website-license.mjs';

// Install before app.ready: macOS may deliver the URL before the first window.
// Only a notification and a sanitized status cross into the renderer.
export function listenForActivation({app,ipc,windows,argv,show,trusted,redeem}) {
  let pending, receiver;
  function notify() {
    if (pending && receiver && !receiver.isDestroyed())
      receiver.send('license:available');
  }
  function receive(args) {
    const ticket = args.map(activationTicket).find(Boolean);
    if (!ticket || pending) return;
    pending = ticket;
    show();
    notify();
  }
  if (windows) {
    receive(argv);
    app.on('second-instance',(_event,args) => receive(args));
  } else {
    app.on('open-url',(event,url) => {
      event.preventDefault();
      receive([url]);
    });
  }
  ipc.handle('license:listen',event => {
    trusted(event);
    receiver = event.sender;
    notify();
  });
  ipc.handle('license:claim',async event => {
    trusted(event);
    if (!pending) return {status:'stale'};
    const ticket = pending;
    pending = undefined;
    return redeem(ticket);
  });
}
