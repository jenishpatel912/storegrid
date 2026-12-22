import { parseEnv } from './env.js';

const valid = { DATABASE_URL: 'postgresql://app_user:secret@localhost:5432/storegrid' };

describe('parseEnv', () => {
  it('fills in defaults', () => {
    expect(parseEnv(valid)).toEqual({ ...valid, NODE_ENV: 'development', PORT: 3000 });
  });

  it('turns PORT text into a number', () => {
    expect(parseEnv({ ...valid, PORT: '8080' }).PORT).toBe(8080);
  });

  it('stops when DATABASE_URL is missing', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });

  it('stops when DATABASE_URL is not a Postgres URL', () => {
    expect(() => parseEnv({ DATABASE_URL: 'mysql://localhost/db' })).toThrow(/DATABASE_URL/);
  });

  it('never puts the value (it may hold a password) in the error', () => {
    let message = '';
    try {
      parseEnv({ DATABASE_URL: 'mysql://user:hunter2@localhost/db' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('hunter2');
  });

  it('stops on an invalid PORT', () => {
    expect(() => parseEnv({ ...valid, PORT: '99999' })).toThrow(/PORT/);
  });
});
