/**
 * Document bytes stored in DLE_Enterprise (docctl.Files). The browser only keeps a blob long enough
 * to upload it or to download a copy the user asked for.
 */

async function readError(res: Response) {
  const body = await res.json().catch(() => null);
  return body?.error || 'DLE Enterprise could not store the file.';
}

export async function putFile(id: string, blob: Blob) {
  const body = new FormData();
  body.append('file', blob, 'document');
  const res = await fetch(`/api/document-management/files/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body,
    credentials: 'same-origin',
  });
  if (!res.ok) throw new Error(await readError(res));
}

export async function getFile(id: string): Promise<Blob | undefined> {
  const res = await fetch(`/api/document-management/files/${encodeURIComponent(id)}`, {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(await readError(res));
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
  if (!res.ok) throw new Error(await readError(res));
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
