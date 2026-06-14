/**
 * Pure (and near-pure) helpers for WhatsApp identifiers, message kinds, and the
 * wait-matching decision. Ported from the Ondokai WhatsAppService — these are the
 * battle-tested bits (LID→phone resolution, stanza-id extraction, reply matching)
 * and they carry the original behavior verbatim.
 *
 * @module identifiers
 */

/**
 * Strips the suffix from a whatsapp-web.js chat/contact ID.
 *
 * ⚠️ For `@lid` ids the returned digits are the opaque LID surrogate, NOT a
 * phone number. Use {@link resolvePhoneFromId} to get the real phone number
 * behind a LID — this helper is only a last-resort fallback.
 *
 * @param {string} serializedId
 * @returns {string}
 */
export function extractPhoneFromId(serializedId) {
  if (!serializedId) return '';
  if (serializedId.endsWith('@c.us')) {
    return serializedId.replace('@c.us', '');
  }
  // LID or unknown format — return part before @
  return serializedId.split('@')[0] || serializedId;
}

/**
 * Best-effort synchronous read of the logged-in user's own phone number.
 * @param {any} client whatsapp-web.js Client (may be null)
 * @returns {string}
 */
export function getMyOwnNumber(client) {
  try {
    const wid = client?.info?.wid;
    return wid?.user || wid?._serialized?.replace('@c.us', '') || '';
  } catch {
    return '';
  }
}

/**
 * Resolves the real phone number behind a whatsapp-web.js chat/contact id.
 *
 * Recent WhatsApp Web builds address users by an opaque "LID"
 * (`<surrogate>@lid`) instead of the phone-based `<number>@c.us`. The LID digits
 * are NOT a phone number, so naively stripping the suffix — or reading
 * `contact.number` — yields the WRONG number. For `@lid` ids we ask the WhatsApp
 * Web store to map the LID back to the phone via the library's injected
 * `enforceLidAndPnRetrieval` helper. Falls back to the raw id only when
 * resolution is genuinely impossible.
 *
 * @param {any} client whatsapp-web.js Client
 * @param {string} serializedId
 * @returns {Promise<string>}
 */
export async function resolvePhoneFromId(client, serializedId) {
  if (!serializedId) return '';
  if (serializedId.endsWith('@c.us')) {
    return serializedId.replace('@c.us', '');
  }
  if (serializedId.endsWith('@lid')) {
    try {
      const phone = await client?.pupPage?.evaluate(
        async (id) => {
          try {
            const res = await window.WWebJS.enforceLidAndPnRetrieval(id);
            return res?.phone?.user || null;
          } catch {
            return null;
          }
        },
        serializedId,
      );
      if (phone) return phone;
    } catch {
      // page/store not ready — fall through to best-effort extraction
    }
  }
  return extractPhoneFromId(serializedId);
}

/**
 * Selects the most-recent 1:1 chats from a raw whatsapp-web.js chat list.
 *
 * Pure (no I/O): filters out groups, status broadcasts and newsletters (keeps
 * only `@c.us` / `@lid`), sorts by last-activity timestamp descending, and caps
 * the result at `limit` (clamped to 1..100).
 *
 * @param {any[]} rawChats
 * @param {number} limit
 * @returns {any[]}
 */
export function selectRecentOneToOneChats(rawChats, limit) {
  const clampedLimit = Math.max(1, Math.min(100, limit));
  return (rawChats || [])
    .filter((c) => {
      const id = c?.id?._serialized || '';
      return !c?.isGroup && (id.endsWith('@c.us') || id.endsWith('@lid'));
    })
    .sort((a, b) => (b?.timestamp || 0) - (a?.timestamp || 0))
    .slice(0, clampedLimit);
}

/**
 * Maps a whatsapp-web.js message `type` to a coarse, friendly kind.
 * @param {string | undefined} type
 * @returns {'text'|'image'|'audio'|'video'|'document'|'sticker'|'location'|'contact'|'other'}
 */
export function mapMessageKind(type) {
  switch (type) {
    case 'chat': return 'text';
    case 'image': return 'image';
    case 'ptt':
    case 'audio': return 'audio';
    case 'video': return 'video';
    case 'document': return 'document';
    case 'sticker': return 'sticker';
    case 'location':
    case 'live_location': return 'location';
    case 'vcard':
    case 'multi_vcard': return 'contact';
    default: return 'other';
  }
}

/**
 * Extracts the stable stanza id from a whatsapp-web.js message id.
 *
 * Serialized ids are `<fromMe>_<remote>_<STANZA>[_<extra>]`. The 4th field is
 * common (group participant jid, or a `_out` direction marker), so the LAST
 * segment is NOT reliably the stanza. Jids never contain `_`, so the stanza is
 * always the third field. A bare quote reference (no separators) is returned
 * as-is.
 *
 * @param {string} id
 * @returns {string}
 */
export function msgStanzaId(id) {
  if (!id) return '';
  const parts = String(id).split('_');
  // Bare stanza id (e.g. a reply's quotedStanzaID) — no separators.
  if (parts.length < 3) return parts[parts.length - 1] || String(id);
  // Serialized id: the stanza is the third field, regardless of any trailing
  // participant jid or direction marker.
  return parts[2] || String(id);
}

/**
 * Extracts the stable, lowercased trailing id segment of the message a reply
 * quotes, reading the raw serialized fields directly from `msg._data`. Returns
 * '' when the data carries no quoted reference.
 *
 * Deliberately does NOT depend on `hasQuotedMsg`: current WhatsApp Web builds
 * frequently omit `data.quotedMsg` from the native `serialize()`, so it reads
 * false even for genuine replies. The raw `quotedStanzaID` is the reliable field.
 *
 * @param {any} data the message `_data` object
 * @returns {string}
 */
export function quotedSegmentFromData(data) {
  const d = data || {};
  const raw =
    (d.quotedStanzaID && String(d.quotedStanzaID)) ||
    d.quotedMsg?.id?._serialized ||
    d.quotedMsg?.id?.id ||
    d.quotedMessage?.id?._serialized ||
    '';
  return raw ? msgStanzaId(String(raw)).toLowerCase() : '';
}

/**
 * Pure decision of whether a wait matches a message. `quotedSeg` must be already
 * resolved by the caller.
 *
 * @param {{ allowFromMe?: boolean, filter?: string, quotedMessageId?: string }} wait
 * @param {{ fromMe: boolean, normalizedCounterpart: string, quotedSeg: string }} message
 * @returns {{ match: boolean, reason?: string }}
 */
export function waitMatchesMessage(wait, message) {
  // Respect the "wait for my own messages" toggle (per wait). By default
  // messages you send yourself are ignored.
  if (message.fromMe && !wait.allowFromMe) {
    return { match: false, reason: 'own message and "wait for my messages" is OFF' };
  }

  // Filter by the counterpart number if configured.
  if (wait.filter && message.normalizedCounterpart !== wait.filter) {
    return {
      match: false,
      reason: `counterpart ${message.normalizedCounterpart || '(empty)'} ≠ filter ${wait.filter}`,
    };
  }

  // Reply filter: only match when the message QUOTES the selected message.
  if (wait.quotedMessageId) {
    if (!message.quotedSeg) {
      return { match: false, reason: 'not a reply (no quoted message reference)' };
    }
    const wantSeg = msgStanzaId(wait.quotedMessageId).toLowerCase();
    if (message.quotedSeg !== wantSeg) {
      return {
        match: false,
        reason: `reply quotes ${message.quotedSeg || '(unknown)'} ≠ target ${wantSeg}`,
      };
    }
  }

  return { match: true };
}
