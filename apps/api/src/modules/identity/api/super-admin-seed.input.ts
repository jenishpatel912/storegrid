import { createInterface } from 'node:readline/promises';
import { z } from 'zod';
import { signUpSchema } from './sign-up.schema.js';

/** The same email and password rules as sign-up. */
export const superAdminSeedSchema = z.strictObject({
  email: signUpSchema.shape.email,
  password: signUpSchema.shape.password,
});

export type SuperAdminSeedInput = z.infer<typeof superAdminSeedSchema>;

/**
 * For scripts and servers without a keyboard: SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD.
 * `undefined` when neither is set (then the command asks); an error message when only one is.
 */
export function inputFromEnv(env: NodeJS.ProcessEnv): SuperAdminSeedInput | string | undefined {
  const { SUPER_ADMIN_EMAIL: email, SUPER_ADMIN_PASSWORD: password } = env;
  if (email === undefined && password === undefined) return undefined;
  if (email === undefined || password === undefined)
    return 'Set both SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD, or neither (to be asked).';
  return parse({ email, password });
}

/** Asks in the terminal. The password is not shown while typing. */
export async function inputFromTerminal(): Promise<SuperAdminSeedInput | string> {
  if (!process.stdin.isTTY)
    return 'No terminal to ask in: set SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD.';
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  const email = await lines.question('Email: ');
  lines.close();
  const password = await askHidden('Password (at least 12 characters): ');
  return parse({ email, password });
}

/** The input, or one line saying what is wrong with it. */
function parse(raw: { email: string; password: string }): SuperAdminSeedInput | string {
  const result = superAdminSeedSchema.safeParse(raw);
  if (result.success) return result.data;
  return result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}

/** Reads one line key by key (raw mode), so nothing is echoed. Ctrl+C cancels. */
function askHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  process.stdout.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.resume();
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = () => {
      stdin.off('data', onKey);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write('\n');
    };
    const onKey = (keys: string) => {
      for (const key of keys) {
        if (key === '\r' || key === '\n') return (finish(), resolve(value));
        if (key === '\u0003') return (finish(), reject(new Error('Cancelled.')));
        if (key === '\u007f' || key === '\b') value = value.slice(0, -1);
        else value += key;
      }
    };
    stdin.on('data', onKey);
  });
}
