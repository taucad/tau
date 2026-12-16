import { describe, expect, it } from 'vitest';
import {
  generateHttpRequestId,
  httpRequestIdSchema,
  readHttpRequestId,
  resolveHttpRequestId,
} from '#http-request-id.js';

describe('httpRequestIdSchema', () => {
  it.each([
    'req_01HZY8C2',
    '0b9c6f1e-2a4d-4f7b-9e8a-3c5d7e9f1a2b',
    '01HZY8C2W4M5N6P7Q8R9S0T1V2',
    'req-1',
    'a'.repeat(64),
  ])('admits %s', (value) => {
    expect(httpRequestIdSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    ['too long', 'a'.repeat(65)],
    ['empty', ''],
    ['whitespace', 'req 1'],
    ['separators', 'req_1;admin=true'],
    ['a dot', 'req.1'],
    ['a colon', 'req:1'],
    ['non-ASCII', 'req_é'],
  ])('refuses %s', (_label, value) => {
    expect(httpRequestIdSchema.safeParse(value).success).toBe(false);
  });
});

describe('generateHttpRequestId', () => {
  it('mints req_ and 21 letters or digits', () => {
    expect(generateHttpRequestId()).toMatch(/^req_[\dA-Za-z]{21}$/u);
  });

  it('mints a different id each time', () => {
    expect(generateHttpRequestId()).not.toBe(generateHttpRequestId());
  });
});

describe('readHttpRequestId', () => {
  it.each([undefined, null, 42, ['req_one', 'req_two'], 'bad id'])('reads %j as none', (value) => {
    expect(readHttpRequestId(value)).toBeUndefined();
  });
});

describe('resolveHttpRequestId', () => {
  const generated = generateHttpRequestId();

  it('propagates a well-formed caller id', () => {
    expect(resolveHttpRequestId('caller-id_1', generated)).toBe('caller-id_1');
  });

  it.each([undefined, 'a'.repeat(65), 'req 1', ['req_one', 'req_two']])(
    'replaces a missing or malformed caller id %j with the generated one',
    (header) => {
      expect(resolveHttpRequestId(header, generated)).toBe(generated);
    },
  );

  it('names none when neither the header nor the generated id is one', () => {
    expect(resolveHttpRequestId('bad id', undefined)).toBeUndefined();
  });
});
