import { lookup } from 'node:dns';
import { get } from 'node:https';
import { BlockList, isIP } from 'node:net';

const domainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const nonPublic = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8], ['169.254.0.0',16],
  ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24], ['192.88.99.0',24], ['192.168.0.0',16],
  ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24], ['224.0.0.0',3],
]) nonPublic.addSubnet(ip, bits);
for (const [ip, bits] of [['2001::',23], ['2001:db8::',32], ['2002::',16], ['3fff::',20]]) {
  nonPublic.addSubnet(ip, bits, 'ipv6');
}
const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');

export function isPublicMailAddress(address) {
  const version = isIP(address);
  return version === 4 ? !nonPublic.check(address) :
    version === 6 && globalIPv6.check(address, 'ipv6') && !nonPublic.check(address, 'ipv6');
}

// Use the checked address for the actual socket, without resolving the name again.
function lookupPublic(host, _options, callback) {
  lookup(host, { all:true }, (error, records) => {
    const found = records?.find(({ address }) => isPublicMailAddress(address));
    if (!found) return callback(error ?? new Error('No public mail configuration server.'));
    callback(null, found.address, found.family);
  });
}

function configURL(domain, source) {
  if (typeof domain !== 'string' || domain.length > 240 || !domainPattern.test(domain)) return null;
  if (source === 'provider') return `https://autoconfig.${domain}/mail/config-v1.1.xml`;
  if (source === 'directory') return `https://autoconfig.thunderbird.net/v1.1/${domain}`;
  return null;
}

async function fetchXML(url) {
  const response = await new Promise((resolve, reject) => {
    get(url, { agent:false, autoSelectFamily:false, lookup:lookupPublic, signal:AbortSignal.timeout(2200) }, resolve)
      .once('error', reject);
  });
  if (response.statusCode !== 200) {
    response.destroy();
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > 64 * 1024) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function findMailConfig(domain, source, read = fetchXML) {
  const url = configURL(domain, source);
  if (!url) return null;
  try { return await read(url); }
  catch { return null; }
}
