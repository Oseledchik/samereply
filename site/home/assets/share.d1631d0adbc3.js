// Phones cannot install the desktop app: pass the page to a computer through any app the visitor uses.
for (const button of document.querySelectorAll('.shareLink')) button.onclick = async () => {
  const url = location.origin + location.pathname;
  try {
    if (navigator.share) return await navigator.share({title:'SameReply',url});
    await navigator.clipboard.writeText(url);
    button.textContent = button.dataset.copied;
  } catch { /* The visitor closed the share sheet. */ }
};
