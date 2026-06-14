/**
 * Tests for the pure wait-matching decision. Ported from the Ondokai
 * WhatsAppService.test.ts.
 */

import { describe, it, expect } from 'vitest';
import { waitMatchesMessage } from '../src/identifiers.js';

const baseMessage = { fromMe: false, normalizedCounterpart: '5511999999999', quotedSeg: '' };

describe('waitMatchesMessage (multi-wait matching)', () => {
  it('a plain message matches a wait with no filters', () => {
    expect(waitMatchesMessage({}, baseMessage).match).toBe(true);
  });

  it('your own message only matches with allowFromMe', () => {
    const ownMessage = { ...baseMessage, fromMe: true };
    expect(waitMatchesMessage({}, ownMessage).match).toBe(false);
    expect(waitMatchesMessage({ allowFromMe: true }, ownMessage).match).toBe(true);
  });

  it('counterpart filter: two waits with different filters — only the matching one passes', () => {
    const waitA = { filter: '5511999999999' };
    const waitB = { filter: '5511888888888' };
    expect(waitMatchesMessage(waitA, baseMessage).match).toBe(true);
    const verdictB = waitMatchesMessage(waitB, baseMessage);
    expect(verdictB.match).toBe(false);
    expect(verdictB.reason).toContain('filter');
  });

  it('one message can match multiple compatible waits (concurrent runs)', () => {
    const waits = [{}, { filter: '5511999999999' }, { allowFromMe: true }];
    const matches = waits.filter((wait) => waitMatchesMessage(wait, baseMessage).match);
    expect(matches).toHaveLength(3);
  });

  it('a reply wait requires a message that quotes the target', () => {
    const wait = { quotedMessageId: 'false_5511999999999@c.us_ABCDEF123' };
    expect(waitMatchesMessage(wait, baseMessage).match).toBe(false);
    expect(waitMatchesMessage(wait, { ...baseMessage, quotedSeg: 'abcdef123' }).match).toBe(true);
    expect(waitMatchesMessage(wait, { ...baseMessage, quotedSeg: 'outroid999' }).match).toBe(false);
  });

  it('a reply wait with a conversation filter applies both', () => {
    const wait = { filter: '5511999999999', quotedMessageId: 'false_5511999999999@c.us_ABCDEF123' };
    expect(waitMatchesMessage(wait, { ...baseMessage, quotedSeg: 'abcdef123' }).match).toBe(true);
    expect(
      waitMatchesMessage(wait, { fromMe: false, normalizedCounterpart: '5511777777777', quotedSeg: 'abcdef123' }).match,
    ).toBe(false);
  });
});
