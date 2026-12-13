const maxUid = 0xffffffff;

export function readEmailPosition(raw) {
  try {
    const { uidValidity, next, mailbox, replayUntil } = JSON.parse(raw || 'null') ?? {};
    if (typeof uidValidity !== 'string' || !/^[1-9]\d{0,9}$/.test(uidValidity) || Number(uidValidity) > maxUid ||
        !Number.isSafeInteger(next) || next < 1 || next > maxUid + 1) return null;
    if (mailbox !== undefined && (typeof mailbox !== 'string' || !/^[a-f0-9]{64}$/.test(mailbox))) return null;
    const replay = Number.isSafeInteger(replayUntil) && replayUntil > next && replayUntil <= maxUid+1;
    return { uidValidity, next, ...(mailbox && { mailbox }), ...(replay && { replayUntil }) };
  } catch { return null; }
}
