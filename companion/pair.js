const status = document.getElementById('status');
const invitation = document.getElementById('invitation');
let busy = false;
async function refresh() {
  if (busy) return;
  try {
    const result = await chrome.runtime.sendMessage({ action: 'status' });
    status.textContent = result?.message ?? 'Companion service worker is unavailable.';
  } catch { status.textContent = 'Companion unavailable. Reload the extension in chrome://extensions.'; }
}
document.getElementById('pair-form').addEventListener('submit', async event => {
  event.preventDefault();
  busy = true;
  try {
    const parsed = JSON.parse(invitation.value);
    const result = await chrome.runtime.sendMessage({ action: 'pair', invitation: parsed });
    if (result.error) throw new Error(result.error);
    invitation.value = ''; // Do not retain the credential in the visible page.
    status.textContent = result.message;
  } catch (error) { status.textContent = error instanceof SyntaxError ? 'Invalid JSON. Copy the complete invitation from /browser pair.' : error.message; }
  finally { busy = false; }
});
document.getElementById('disconnect').addEventListener('click', async () => {
  busy = true;
  try { const result = await chrome.runtime.sendMessage({ action: 'disconnect' }); status.textContent = result.error ?? result.message; invitation.value = ''; }
  finally { busy = false; }
});
refresh();
setInterval(refresh, 1500);
