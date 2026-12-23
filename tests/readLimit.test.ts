// The public pages' read limit (middleware/readLimit.ts), per client IP and window. Run with:
// npm test

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { HttpError } from '../src/httpError.ts';
import { readLimit, TOO_MANY_READS } from '../src/middleware/readLimit.ts';

/** Reads as `ip` at `clock.at`: what `next` got (undefined: let through) and Retry-After. */
function reader(handler: ReturnType<typeof readLimit>) {
  return (ip: string) => {
    let passed: unknown = 'not called';
    let retryAfter: string | undefined;
    const response = {
      setHeader: (name: string, value: string) => {
        if (name === 'Retry-After') retryAfter = value;
      },
    } as unknown as Response;
    const next: NextFunction = (error?: unknown) => {
      passed = error;
    };
    handler({ ip } as unknown as Request, response, next);
    return { passed, retryAfter };
  };
}

describe('Límite de lecturas públicas', () => {
  it('deja pasar hasta el máximo por IP y frena el resto hasta la próxima ventana', () => {
    const clock = { at: 0 };
    const read = reader(readLimit({ max: 2, windowMs: 60_000, now: () => clock.at }));
    assert.equal(read('1.1.1.1').passed, undefined);
    assert.equal(read('1.1.1.1').passed, undefined);
    clock.at = 15_000;
    const refused = read('1.1.1.1');
    assert.ok(refused.passed instanceof HttpError);
    assert.equal(refused.passed.status, 429);
    assert.equal(refused.passed.message, TOO_MANY_READS);
    assert.equal(refused.retryAfter, '45');
    // Another IP has its own count.
    assert.equal(read('2.2.2.2').passed, undefined);
    // A new window, a new count.
    clock.at = 60_000;
    assert.equal(read('1.1.1.1').passed, undefined);
  });
});
