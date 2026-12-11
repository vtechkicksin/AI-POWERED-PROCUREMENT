import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const validEnv = {
  NODE_ENV: 'test',
  PORT: '4000',
  DATABASE_URL: 'postgres://app_user:pw@localhost:5434/procurement_test',
  JWT_SECRET: 'a'.repeat(32),
};

describe('loadConfig', () => {
  it('accepts a valid environment and converts types', () => {
    const config = loadConfig(validEnv);

    expect(config.PORT).toBe(4000); // string from env -> number
    expect(config.NODE_ENV).toBe('test');
  });

  it('applies defaults for optional values', () => {
    const { PORT: _port, NODE_ENV: _env, ...rest } = validEnv;
    const config = loadConfig(rest);

    expect(config.PORT).toBe(3000);
    expect(config.NODE_ENV).toBe('development');
  });

  it('rejects a JWT_SECRET shorter than 32 characters', () => {
    expect(() => loadConfig({ ...validEnv, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });

  it('rejects an invalid DATABASE_URL', () => {
    expect(() => loadConfig({ ...validEnv, DATABASE_URL: 'not-a-url' })).toThrow(/DATABASE_URL/);
  });

  it('never includes the secret value in the error message', () => {
    const secret = 'super-secret-but-too-short';

    expect(() => loadConfig({ ...validEnv, JWT_SECRET: secret })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining(secret) }),
    );
  });
});
