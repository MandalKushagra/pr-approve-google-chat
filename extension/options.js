// Settings page (also the toolbar popup). All token handling happens in the
// service worker; this page only sends it messages.
'use strict';

const form = document.getElementById('form');
const input = document.getElementById('token');
const saveButton = document.getElementById('save');
const clearButton = document.getElementById('clear');
const statusEl = document.getElementById('status');

function setStatus(text, kind = '') {
  statusEl.textContent = text;
  statusEl.dataset.kind = kind;
}

function showConnected(prefix, res) {
  const text = `${prefix}Connected to GitHub as @${res.login}.`;
  if (res.warning) setStatus(`${text} ${res.warning}`, 'warn');
  else setStatus(text, 'good');
}

async function send(message) {
  try {
    return (await chrome.runtime.sendMessage(message)) || { ok: false, message: 'No reply from the extension.' };
  } catch (error) {
    return { ok: false, message: String(error?.message || error) };
  }
}

async function refresh() {
  setStatus('Checking saved token…');
  const res = await send({ type: 'token-status' });
  clearButton.hidden = !res.hasToken;
  if (res.hasToken && res.ok) showConnected('', res);
  else if (res.hasToken) setStatus(`The saved token doesn't work: ${res.message}`, 'bad');
  else if (res.ok) setStatus('No token saved yet. Paste one below.');
  else setStatus(res.message, 'bad');
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  saveButton.disabled = true;
  setStatus('Checking the token with GitHub…');
  const res = await send({ type: 'save-token', token: input.value });
  saveButton.disabled = false;
  if (res.ok) {
    input.value = '';
    clearButton.hidden = false;
    showConnected('Saved. ', res);
  } else {
    setStatus(res.message, 'bad');
  }
});

clearButton.addEventListener('click', async () => {
  const res = await send({ type: 'clear-token' });
  if (res.ok) {
    clearButton.hidden = true;
    setStatus('Token removed.');
  } else {
    setStatus(res.message, 'bad');
  }
});

refresh();
