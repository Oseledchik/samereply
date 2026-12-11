const text = (element, tag) => element.querySelector(':scope > ' + tag)?.textContent.trim() ?? '';
const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function parseMailConfig(xml, domain) {
  if (!xml || /<!DOCTYPE/i.test(xml)) return null;
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.documentElement.tagName !== 'clientConfig') return null;
  for (const provider of doc.querySelectorAll('clientConfig > emailProvider')) {
    if (![...provider.querySelectorAll(':scope > domain')].some(node => node.textContent.trim().toLowerCase() === domain)) continue;
    const servers = (tag, type) => [...provider.querySelectorAll(`:scope > ${tag}[type="${type}"]`)]
      .filter(server => [...server.querySelectorAll(':scope > authentication')]
        .some(node => ['password-cleartext','plain'].includes(node.textContent.trim())))
      .map(server => ({
        host:text(server, 'hostname').toLowerCase(), port:text(server, 'port'),
        socket:text(server, 'socketType').toUpperCase(), user:text(server, 'username'),
      }))
      .filter(server => hostname.test(server.host) && server.host.length <= 253 &&
        ['%EMAILADDRESS%','%EMAILLOCALPART%'].includes(server.user));
    const incoming = servers('incomingServer', 'imap').filter(server => server.port === '993' && server.socket === 'SSL');
    const outgoing = servers('outgoingServer', 'smtp').filter(server =>
      (server.port === '587' && server.socket === 'STARTTLS') || (server.port === '465' && server.socket === 'SSL'));
    for (const imap of incoming) {
      const smtp = outgoing.find(server => server.user === imap.user);
      if (!smtp) continue;
      return { name:text(provider, 'displayName').slice(0, 80) || domain,
        imapHost:imap.host, imapPort:imap.port, smtpHost:smtp.host, smtpPort:smtp.port,
        smtpSecure:smtp.socket === 'SSL' ? 'true' : 'false', localUser:imap.user === '%EMAILLOCALPART%' };
    }
  }
  return null;
}
