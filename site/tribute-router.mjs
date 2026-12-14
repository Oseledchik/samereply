const sameReply = 'https://samereply.impria.app/api/license/tribute';
const original = 'https://impria.app/api/pro/tribute-webhook';
const digital = new Set(['new_digital_product', 'digital_product_refunded']);
const maxSize = 65536;
const status = code => new Response(null, {status:code, headers:{'Cache-Control':'no-store'}});

export async function routeTribute(request, env) {
  if (new URL(request.url).pathname !== '/tribute') return status(404);
  if (request.method !== 'POST') return status(405);
  const signature = request.headers.get('trbt-signature') || '';
  if (!/^[a-f0-9]{64}$/i.test(signature)) return status(401);
  if (!request.body) return status(400);
  if (Number(request.headers.get('content-length')) > maxSize) return status(413);
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > maxSize) return status(413);
    chunks.push(chunk);
  }
  // The receiving service verifies the signature over the exact bytes, not re-encoded JSON.
  const raw = await new Blob(chunks).arrayBuffer();
  let event;
  try { event = JSON.parse(new TextDecoder().decode(raw)); }
  catch { return status(400); }
  if (typeof event?.name !== 'string') return status(400);
  const ids = env.SAMEREPLY_PRODUCTS;
  // Retired listings still belong to SameReply, not to the other service.
  if (!Array.isArray(ids) || ids.length === 0 || new Set(ids).size !== ids.length ||
      !ids.every(id => Number.isSafeInteger(id) && id > 0)) return status(503);
  const forSameReply = digital.has(event.name) && ids.includes(event.payload?.product_id);
  try {
    const receiver = forSameReply ? env.SAME_REPLY : env.ORIGINAL;
    const response = await receiver.fetch(forSameReply ? sameReply : original, {
      method:'POST', redirect:'manual', signal:AbortSignal.timeout(8000),
      headers:{'Content-Type':'application/json','trbt-signature':signature}, body:raw,
    });
    // Never fall back to the other product. Tribute retries failures.
    return status(response.ok ? 200 : response.status >= 400 ? response.status : 502);
  } catch { return status(502); }
}

export default { fetch:routeTribute };
