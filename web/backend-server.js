// The desktop version: the app on this PC does the work and keeps the songs. app/server.py serves this as backend.js.
async function call(path, options = {}) {
  const reply = await fetch('/api/songs' + path, options);
  if (!reply.ok) throw new Error((await reply.json().catch(() => ({}))).error ?? 'The app did not answer. Is its window still open?');
  return reply.status === 204 ? null : reply.json();
}
const json = (method, data) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

export const links = true; // can fetch YouTube links
export const start = async () => {};
export const list = () => call('');
export const addLink = link => call('', json('POST', { link }));
export const addFile = file => {
  const body = new FormData();
  body.append('file', file);
  return call('', { method: 'POST', body });
};
export const retry = id => call(`/${id}/retry`, { method: 'POST' });
export const update = id => call(`/${id}/update`, { method: 'POST' });
export const notes = id => call(`/${id}/notes`);
export const saveNotes = (id, data) => call(`/${id}/notes`, json('PUT', data));
export const audio = async id => `/api/songs/${id}/audio`;
export const remove = null; // songs are plain folders on this PC
