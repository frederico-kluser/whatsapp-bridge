/**
 * Tests for the pure identifier helpers. Ported from the Ondokai
 * WhatsAppService.test.ts — with the Electron mock dropped (these helpers have
 * zero Electron coupling here).
 */

import { describe, it, expect } from 'vitest';
import {
  selectRecentOneToOneChats,
  quotedSegmentFromData,
  msgStanzaId,
  mapMessageKind,
  extractPhoneFromId,
} from '../src/identifiers.js';

const chat = (id, t, isGroup = false) => ({
  id: { _serialized: id },
  timestamp: t,
  isGroup,
});

describe('selectRecentOneToOneChats', () => {
  it('keeps only 1:1 chats (@c.us / @lid), dropping groups, status and newsletters', () => {
    const input = [
      chat('5511111111111@c.us', 100),
      chat('123@lid', 90),
      chat('120363000000000000@g.us', 200, true), // group
      chat('status@broadcast', 300),
      chat('abc@newsletter', 400),
    ];
    const out = selectRecentOneToOneChats(input, 50);
    expect(out.map((c) => c.id._serialized)).toEqual([
      '5511111111111@c.us',
      '123@lid',
    ]);
  });

  it('sorts by timestamp descending (most recent first)', () => {
    const input = [chat('1@c.us', 100), chat('2@c.us', 300), chat('3@c.us', 200)];
    const out = selectRecentOneToOneChats(input, 50);
    expect(out.map((c) => c.id._serialized)).toEqual(['2@c.us', '3@c.us', '1@c.us']);
  });

  it('caps the result at the given limit (clamped to 1..100)', () => {
    const input = Array.from({ length: 10 }, (_, i) => chat(`${i}@c.us`, i));
    expect(selectRecentOneToOneChats(input, 3)).toHaveLength(3);
    expect(selectRecentOneToOneChats(input, 0)).toHaveLength(1); // clamp min 1
    expect(selectRecentOneToOneChats(input, 999)).toHaveLength(10); // clamp max 100
  });

  it('handles missing/empty input and missing fields gracefully', () => {
    expect(selectRecentOneToOneChats([], 50)).toEqual([]);
    expect(selectRecentOneToOneChats(undefined, 50)).toEqual([]);
    const withMissing = [{ id: {} }, chat('1@c.us', 100)];
    const out = selectRecentOneToOneChats(withMissing, 50);
    expect(out.map((c) => c.id._serialized)).toEqual(['1@c.us']);
  });
});

describe('quotedSegmentFromData (reply matching)', () => {
  it('extracts the stanza segment from quotedStanzaID', () => {
    expect(quotedSegmentFromData({ quotedStanzaID: '3EB0ABC123' })).toBe('3eb0abc123');
  });

  it('matches a picker _serialized id against the reply stanza (case-insensitive)', () => {
    const pickerId = 'false_5511999998888@c.us_3EB0ABC123';
    const wantSeg = pickerId.split('_').pop().toLowerCase();
    expect(quotedSegmentFromData({ quotedStanzaID: '3EB0ABC123' })).toBe(wantSeg);
  });

  it('works even when hasQuotedMsg/quotedMsg is absent (the reported bug)', () => {
    expect(quotedSegmentFromData({ quotedStanzaID: 'ABCDEF', quotedMsg: undefined })).toBe('abcdef');
  });

  it('falls back to the quoted message object id when no stanza id', () => {
    expect(quotedSegmentFromData({ quotedMsg: { id: { _serialized: 'true_55@c.us_ZZZ9' } } })).toBe('zzz9');
  });

  it('returns empty string when there is no quoted reference at all', () => {
    expect(quotedSegmentFromData({})).toBe('');
    expect(quotedSegmentFromData(undefined)).toBe('');
    expect(quotedSegmentFromData({ body: 'hi' })).toBe('');
  });
});

describe('msgStanzaId (stanza extraction)', () => {
  it('takes the THIRD field as the stanza, not the trailing marker (the reported bug)', () => {
    expect(msgStanzaId('true_224017105571934@lid_3EB05FBA5A2DE4F2505A82_out')).toBe('3EB05FBA5A2DE4F2505A82');
    expect(msgStanzaId('false_120363@g.us_3EB07FB0_5511999@c.us')).toBe('3EB07FB0');
  });

  it('still handles classic 3-field ids and bare stanza ids', () => {
    expect(msgStanzaId('false_5511999@c.us_3EB0ABC')).toBe('3EB0ABC');
    expect(msgStanzaId('3EB0XYZ')).toBe('3EB0XYZ');
    expect(msgStanzaId('')).toBe('');
  });

  it('matches a 4-field send id against the bare reply stanza (end-to-end of the fix)', () => {
    const sentId = 'true_224017105571934@lid_3EB05FBA5A2DE4F2505A82_out';
    const wantSeg = msgStanzaId(sentId).toLowerCase();
    const gotSeg = quotedSegmentFromData({ quotedStanzaID: '3EB05FBA5A2DE4F2505A82' });
    expect(wantSeg).toBe('3eb05fba5a2de4f2505a82');
    expect(gotSeg).toBe(wantSeg);
  });
});

describe('mapMessageKind', () => {
  it('maps known whatsapp-web.js types to coarse kinds', () => {
    expect(mapMessageKind('chat')).toBe('text');
    expect(mapMessageKind('ptt')).toBe('audio');
    expect(mapMessageKind('audio')).toBe('audio');
    expect(mapMessageKind('image')).toBe('image');
    expect(mapMessageKind('video')).toBe('video');
    expect(mapMessageKind('sticker')).toBe('sticker');
    expect(mapMessageKind('vcard')).toBe('contact');
    expect(mapMessageKind('location')).toBe('location');
    expect(mapMessageKind(undefined)).toBe('other');
    expect(mapMessageKind('weird')).toBe('other');
  });
});

describe('extractPhoneFromId', () => {
  it('strips @c.us to digits and falls back for other suffixes', () => {
    expect(extractPhoneFromId('5511999999999@c.us')).toBe('5511999999999');
    expect(extractPhoneFromId('123456@lid')).toBe('123456');
    expect(extractPhoneFromId('')).toBe('');
  });
});
