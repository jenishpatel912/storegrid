import { stripVTControlCharacters } from 'node:util';
import { CLS_ID, ClsServiceManager } from 'nestjs-cls';
import { AppLogger } from './app.logger.js';

/** Captures what the logger writes to stdout. */
function captureStdout(fn: () => void): string {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    lines.push(String(chunk));
    return true;
  });
  try {
    fn();
  } finally {
    spy.mockRestore();
  }
  return lines.join('');
}

describe('AppLogger', () => {
  const inRequest = (id: string, fn: () => void) => {
    const cls = ClsServiceManager.getClsService();
    cls.run(() => {
      cls.set(CLS_ID, id);
      fn();
    });
  };

  it('adds the request id to JSON lines written during a request', () => {
    const logger = new AppLogger({ json: true });
    const out = captureStdout(() => inRequest('req-1', () => logger.log('hello', 'Test')));
    expect(JSON.parse(out)).toMatchObject({
      message: 'hello',
      context: 'Test',
      requestId: 'req-1',
    });
  });

  it('adds the request id to readable lines too', () => {
    const logger = new AppLogger({ json: false });
    const out = captureStdout(() => inRequest('req-2', () => logger.log('hello', 'Test')));
    expect(stripVTControlCharacters(out)).toContain('[Test] (req-2) ');
  });

  it('writes no request id outside a request (start-up, background work)', () => {
    const logger = new AppLogger({ json: true });
    const out = captureStdout(() => logger.log('starting', 'Test'));
    expect(JSON.parse(out)).not.toHaveProperty('requestId');
  });

  it('never writes a password or token value', () => {
    const logger = new AppLogger({ json: true });
    const out = captureStdout(() =>
      logger.log({ user: { email: 'a@example.com', password: 'hunter2hunter2' }, token: 't0k' }),
    );
    expect(out).not.toMatch(/hunter2|t0k/);
    expect(out).toContain('a@example.com');
  });
});
