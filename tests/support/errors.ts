import { expect } from 'vitest';
import { BusinessError, type ErrorBody } from '@twiggy/contracts';

/** Asserts a typed business rejection and returns its body for further checks. */
export async function rejection(promise: Promise<unknown>, code: string): Promise<ErrorBody> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(BusinessError);
    expect((error as BusinessError).code).toBe(code);
    return (error as BusinessError).body;
  }
  throw new Error(`Expected ${code}, but the call succeeded.`);
}
