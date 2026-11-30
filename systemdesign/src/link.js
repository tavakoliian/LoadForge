// LoadForge — database-backed Share Links and legacy #d= links.
import { isDesignSnapshot, isShareId, snapshotDesign } from './design-snapshot.js';

const SHARE_API = '/api/shares';
export const SHARE_PARAM = 's';

export function editorUrl(href = location.href) {
  const url = new URL(href);
  url.search = '';
  url.hash = '';
  return url;
}

export async function createShareLink(design) {
  const body = JSON.stringify(snapshotDesign(design));
  const failed = 'Could not save the shared design. Try again.';
  let response;
  try {
    response = await fetch(SHARE_API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error(failed);
  }
  if (response.status === 413) throw new Error('This design is too large to share. You can save it to a file.');
  if (response.status === 400) throw new Error('This design has invalid or unsupported settings.');
  if (!response.ok) throw new Error(failed);
  const share = await response.json().catch(() => null);
  if (!isShareId(share?.id)) throw new Error(failed);

  const url = editorUrl();
  url.searchParams.set(SHARE_PARAM, share.id);
  return url.href;
}

export async function loadShareLink(url) {
  const id = url.searchParams.get(SHARE_PARAM);
  if (id === null) return parseLegacyLink(url);
  const notFound = { error: 'This share link was not found.' };
  if (!isShareId(id)) return notFound;
  try {
    const response = await fetch(`${SHARE_API}?id=${id}`, { signal: AbortSignal.timeout(20_000) });
    if (response.status === 404) return notFound;
    if (response.ok) {
      const { design } = await response.json();
      return isDesignSnapshot(design) ? { design } : { error: 'This link contains an unsupported design.' };
    }
  } catch { /* Keep the editor available when the request fails. */ }
  return { error: 'Could not open the shared design. Try reloading this page.' };
}

function legacyPayload(url) {
  return new URLSearchParams(url.hash.slice(1)).get('d');
}

export function isLegacyShareNavigation(oldHref, newHref) {
  const next = new URL(newHref);
  return !next.searchParams.has(SHARE_PARAM) && Boolean(legacyPayload(next) || legacyPayload(new URL(oldHref)));
}

function parseLegacyLink(url) {
  const payload = legacyPayload(url);
  if (!payload) return null;
  let json;
  try {
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const bytes = Uint8Array.from(bin, (char) => char.charCodeAt(0));
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { error: 'This link looks damaged — it could not be decoded.' };
  }
  if (!json || typeof json !== 'object') return { error: 'This link does not contain a design.' };
  if (json.v !== 1 && json.v !== undefined) {
    return { error: `This link was made by a newer version (v${json.v}). Please open it in the latest LoadForge.` };
  }
  const d = json.d || json.design || json;
  if (!Array.isArray(d.nodes) || (d.edges != null && !Array.isArray(d.edges))) {
    return { error: 'This link does not contain a valid design.' };
  }
  return { design: { version: 1, nodes: d.nodes, edges: d.edges ?? [], seed: d.seed ?? 1, faults: d.faults ?? [], notes: d.notes ?? [] } };
}

export async function copyText(text) {
  if (typeof text !== 'string') {
    // Start the write during the click, even when the URL is still being saved.
    if (typeof ClipboardItem === 'function' && navigator.clipboard?.write) {
      const blob = text.then((url) => new Blob([url], { type: 'text/plain' }));
      blob.catch(() => {}); // The browser can reject the write before reading the blob.
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
        return true;
      } catch { /* Fall back to writing the resolved URL. */ }
    }
    try { text = await text; } catch { return false; }
  }

  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    try {
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      ta.remove();
    }
  }
}
