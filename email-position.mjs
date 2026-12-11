const maxUid = 0xffffffff;

export function readEmailPosition(raw) {
  try {
    const { uidValidity, next, mailbox } = JSON.parse(raw || 'null') ?? {};
    if (typeof uidValidity !== 'string' || !/^[1-9]\d{0,9}$/.test(uidValidity) || Number(uidValidity) > maxUid ||
        !Number.isSafeInteger(next) || next < 1 || next > maxUid + 1) return null;
    if (mailbox !== undefined && (typeof mailbox !== 'string' || !/^[a-f0-9]{64}$/.test(mailbox))) return null;
    return { uidValidity, next, ...(mailbox && { mailbox }) };
  } catch { return null; }
}
