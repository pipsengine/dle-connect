/**
 * Document bytes stored in DLE_Enterprise (docctl.Files). The browser only keeps a blob long enough
 * to upload it or to download a copy the user asked for.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function send(url: string, init: RequestInit, attempt = 0): Promise<Response> {
  const res = await fetch(url, init);
  // IIS answers 502/503/504 with an HTML page when the Node process is busy or restarting.
  if (attempt < 2 && (res.status === 502 || res.status === 503 || res.status === 504)) {
    await sleep(400 * (attempt + 1));
    return send(url, init, attempt + 1);
  }
  return res;
}

async function readError(res: Response, action: 'load' | 'store') {
  const body = await res.json().catch(() => null);
  if (body?.error) return body.error;
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    return action === 'store'
      ? 'The document service was interrupted while storing the file. Try again.'
      : 'The document service was interrupted while loading the file. Try again.';
  }
  return action === 'store' ? 'DLE Enterprise could not store the file.' : 'DLE Enterprise could not load the file.';
}

export async function putFile(id: string, blob: Blob, fileName?: string) {
  const body = new FormData();
  body.append('file', blob, fileName?.trim() || 'document');
  const res = await send(`/api/document-management/files/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body,
    credentials: 'same-origin',
  });
  if (!res.ok) throw new Error(await readError(res, 'store'));
}

export async function getFile(id: string): Promise<Blob | undefined> {
  const res = await send(`/api/document-management/files/${encodeURIComponent(id)}`, {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(await readError(res, 'load'));
  return res.blob();
}

export async function deleteFiles(ids: string[]) {
  if (!ids.length) return;
  const res = await fetch('/api/document-management/files', {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) throw new Error(await readError(res, 'store'));
}

/** Saves a blob to the user's device under the given name. */
export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
