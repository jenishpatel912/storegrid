// Joining a store from an invite link (Step 9, piece 9.4; R3).
// Against the real Postgres, through the real app.
import { type INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

interface Person {
  token: string;
  userId: string;
}

const INVALID = 'This invite link is not valid or has expired.';

describe('joining a store from an invite link', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let ana: Person; // Owner of acme
  let bob: Person; // Owner of bolt; has an account, gets invited to acme
  let acme: string;
  let bolt: string;
  let picker: string; // acme's "Picker" role id
  const logged: string[] = [];

  const http = () => request(app.getHttpServer());
  const auth = (req: request.Test, person?: Person) =>
    person ? req.set('Authorization', `Bearer ${person.token}`) : req;

  async function merchant(name: string): Promise<Person & { storeId: string }> {
    const res = await http()
      .post('/auth/signup')
      .send({
        email: `${name}@example.com`,
        password: 'a long passphrase',
        storeName: `${name} shop`,
        storeSlug: `${name}-shop`,
        currency: 'USD',
      })
      .expect(201);
    const body = res.body as { accessToken: string; user: { id: string }; store: { id: string } };
    return { token: body.accessToken, userId: body.user.id, storeId: body.store.id };
  }

  const inStore = <T>(storeId: string, fn: (tx: TenantTx) => Promise<T>) =>
    app.get(StoreContext).run({ storeId }, () => app.get(TenantDb).run<T>(fn));

  /** Ana invites `email` to acme as Picker; returns the link's path, read from the API log. */
  async function inviteToAcme(email: string): Promise<{ path: string; token: string }> {
    await auth(http().post(`/stores/${acme}/invitations`), ana)
      .send({ email, roleId: picker })
      .expect(201);
    const line = logged.findLast((l) => l.startsWith(`Invitation link for ${email}: `));
    const match = line?.match(/\/invite\/([0-9a-f-]{36})\/([\w-]{43})$/);
    if (!match) throw new Error(`No link logged for ${email}`);
    return { path: `/invites/${match[1]}/${match[2]}`, token: match[2] };
  }

  const myStores = async (person: Person) =>
    (
      (await auth(http().get('/me/stores'), person).expect(200)).body as {
        stores: { id: string; role: { name: string } }[];
      }
    ).stores;

  const membershipsOf = (userId: string) =>
    inStore(acme, (tx) => tx.membership.count({ where: { userId } }));

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();
    prisma = app.get(PRISMA);

    const a = await merchant('ana');
    const b = await merchant('bob');
    [ana, bob, acme, bolt] = [a, b, a.storeId, b.storeId];
    picker = await inStore(acme, async (tx) => {
      const role = await tx.role.create({ data: { storeId: acme, name: 'Picker' } });
      await tx.rolePermission.create({
        data: { storeId: acme, roleId: role.id, permissionKey: 'orders:read' },
      });
      return role.id;
    });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
    await resetTestDatabase();
  });

  describe('GET /invites/{storeId}/{token}: the preview', () => {
    it('anyone with the link sees the store, email and role, and whether an account exists', async () => {
      const forBob = await inviteToAcme('bob@example.com');
      const forNew = await inviteToAcme('newbie@example.com');
      const bobView = await http().get(forBob.path).expect(200);
      expect(bobView.body).toMatchObject({
        store: { name: 'ana shop' },
        email: 'bob@example.com',
        role: { name: 'Picker' },
        accountExists: true,
      });
      const newView = await http().get(forNew.path).expect(200);
      expect(newView.body).toMatchObject({ email: 'newbie@example.com', accountExists: false });
    });

    it('every bad link gets the same 404: unknown token, bad shapes, the wrong store', async () => {
      const { token } = await inviteToAcme('shape@example.com');
      const unknown = 'A'.repeat(43);
      const paths = [
        `/invites/${acme}/${unknown}`,
        `/invites/${acme}/too-short`,
        `/invites/not-a-uuid/${token}`,
        `/invites/${bolt}/${token}`, // a real token, but in another store's link
      ];
      for (const path of paths) {
        const res = await http().get(path).expect(404);
        expect((res.body as ProblemDetails).detail).toBe(INVALID);
      }
    });
  });

  describe('POST /invites/{storeId}/{token}/accept: someone with an account', () => {
    it('signed in with another email → 403, and the link still works afterwards', async () => {
      const { path } = await inviteToAcme('carol@example.com');
      const res = await auth(http().post(`${path}/accept`), bob).expect(403);
      expect((res.body as ProblemDetails).detail).toBe(
        'This invite is for a different email address.',
      );
      await http().get(path).expect(200);
    });

    it('needs a token → 401', async () => {
      const { path } = await inviteToAcme('dave@example.com');
      await http().post(`${path}/accept`).expect(401);
    });

    it('the invited person accepts → 200, joins with the role, the link stops working', async () => {
      const path = (logged.findLast((l) => l.includes('bob@example.com')) ?? '').replace(
        /^.*(\/invite\/)/,
        '/invites/',
      );
      const res = await auth(http().post(`${path}/accept`), bob).expect(200);
      expect(res.body).toMatchObject({
        store: { id: acme, name: 'ana shop' },
        role: { id: picker, name: 'Picker', permissions: ['orders:read'] },
      });
      expect((await myStores(bob)).map((s) => [s.id, s.role.name])).toContainEqual([
        acme,
        'Picker',
      ]);
      await auth(http().post(`${path}/accept`), bob).expect(404);
      await http().get(path).expect(404);

      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { storeId: acme, action: 'store.invitation.accepted' },
      });
      expect(entry.actorUserId).toBe(bob.userId);
      expect(entry.metadata).toMatchObject({
        email: 'bob@example.com',
        roleName: 'Picker',
        invitedById: ana.userId,
      });
    });

    it('two accepts at the same moment: one joins, the other gets 404, one membership', async () => {
      const erin = await merchant('erin');
      const { path } = await inviteToAcme('erin@example.com');
      const results = await Promise.all([
        auth(http().post(`${path}/accept`), erin),
        auth(http().post(`${path}/accept`), erin),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
      expect(await membershipsOf(erin.userId)).toBe(1);
    });

    it('already a member (added another way meanwhile) → 409, and the invite is kept', async () => {
      const finn = await merchant('finn');
      const { path } = await inviteToAcme('finn@example.com');
      await inStore(acme, (tx) =>
        tx.membership.create({ data: { storeId: acme, userId: finn.userId, roleId: picker } }),
      );
      await auth(http().post(`${path}/accept`), finn).expect(409);
      await http().get(path).expect(200);
    });
  });

  describe('POST /invites/{storeId}/{token}/signup: someone new', () => {
    it('creates the account with the invited email, joins, signs in → 201', async () => {
      const path = (logged.findLast((l) => l.includes('newbie@example.com')) ?? '').replace(
        /^.*(\/invite\/)/,
        '/invites/',
      );
      const res = await http()
        .post(`${path}/signup`)
        .send({ password: 'a long passphrase' })
        .expect(201);
      const body = res.body as {
        accessToken: string;
        user: { id: string; email: string };
        store: { id: string };
        role: { name: string };
      };
      expect(body).toMatchObject({
        tokenType: 'Bearer',
        user: { email: 'newbie@example.com' },
        store: { id: acme },
        role: { name: 'Picker' },
      });
      expect(res.get('Set-Cookie')?.some((c) => c.startsWith('__Secure-sg-refresh='))).toBe(true);
      expect(JSON.stringify(res.body)).not.toMatch(/refreshToken/);

      // Signed in, a member of acme only: joining creates no store of their own.
      const newbie = { token: body.accessToken, userId: body.user.id };
      expect((await myStores(newbie)).map((s) => s.id)).toEqual([acme]);
      await auth(http().get(`/stores/${acme}`), newbie).expect(200);

      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { storeId: acme, action: 'store.invitation.accepted', actorUserId: newbie.userId },
      });
      expect(entry.metadata).toMatchObject({ email: 'newbie@example.com' });
      await http().post(`${path}/signup`).send({ password: 'a long passphrase' }).expect(404);
    });

    it('the new account can sign in with the chosen password', async () => {
      await http()
        .post('/auth/login')
        .send({ email: 'newbie@example.com', password: 'a long passphrase' })
        .expect(200);
    });

    it('an email that already has an account → 409 "sign in"; nothing is used up', async () => {
      const { path } = await inviteToAcme('ana-twin@example.com');
      await merchant('ana-twin');
      const res = await http()
        .post(`${path}/signup`)
        .send({ password: 'a long passphrase' })
        .expect(409);
      expect((res.body as ProblemDetails).detail).toMatch(/Sign in to accept/);
      await http().get(path).expect(200);
    });

    it.each([
      ['a short password', { password: 'short' }],
      [
        'an email (it always comes from the invite)',
        { password: 'a long passphrase', email: 'me@x.com' },
      ],
    ])('%s → 400', async (_, body) => {
      const { path } = await inviteToAcme(
        `body-${Math.random().toString(36).slice(2)}@example.com`,
      );
      await http().post(`${path}/signup`).send(body).expect(400);
    });

    it('two sign-ups from one link at the same moment: one account, one membership', async () => {
      const { path } = await inviteToAcme('gina@example.com');
      const results = await Promise.all(
        [1, 2].map(() => http().post(`${path}/signup`).send({ password: 'a long passphrase' })),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.map((r) => r.status).sort()[0]).toBe(201);
      expect(await prisma.user.count({ where: { email: 'gina@example.com' } })).toBe(1);
      const gina = await prisma.user.findUniqueOrThrow({ where: { email: 'gina@example.com' } });
      expect(await membershipsOf(gina.id)).toBe(1);
    });
  });

  describe('links that stopped working', () => {
    it('expired → the same 404 everywhere', async () => {
      const { path } = await inviteToAcme('late@example.com');
      await inStore(acme, (tx) =>
        tx.storeInvitation.updateMany({
          where: { email: 'late@example.com' },
          data: { expiresAt: new Date(Date.now() - 1000) },
        }),
      );
      await http().get(path).expect(404);
      await http().post(`${path}/signup`).send({ password: 'a long passphrase' }).expect(404);
      expect(await prisma.user.count({ where: { email: 'late@example.com' } })).toBe(0);
    });

    it('revoked while being accepted → 404, and the person does not join', async () => {
      const hana = await merchant('hana');
      const { path } = await inviteToAcme('hana@example.com');
      // The revoke has deleted the row but not committed yet. The accept arrives meanwhile: it
      // can still read the invite, then waits at the row, and finds it gone once the revoke commits.
      let accepting: Promise<request.Response> | undefined;
      await inStore(acme, async (tx) => {
        await tx.storeInvitation.deleteMany({ where: { email: 'hana@example.com' } });
        accepting = auth(http().post(`${path}/accept`), hana).then((res) => res);
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      expect((await accepting)?.status).toBe(404);
      expect(await membershipsOf(hana.userId)).toBe(0);
    });

    it('revoked → 404', async () => {
      const { path } = await inviteToAcme('gone@example.com');
      const list = (await auth(http().get(`/stores/${acme}/invitations`), ana).expect(200))
        .body as { invitations: { id: string; email: string }[] };
      const id = list.invitations.find((i) => i.email === 'gone@example.com')?.id;
      await auth(http().delete(`/stores/${acme}/invitations/${id}`), ana).expect(204);
      await http().get(path).expect(404);
    });
  });

  it('a role used by an accepted invite, which nobody holds any more, can be deleted', async () => {
    // Everyone who joined as Picker is removed, and the waiting Picker invites are revoked.
    const holders = await inStore(acme, (tx) =>
      tx.membership.findMany({ where: { roleId: picker } }),
    );
    for (const h of holders) {
      await auth(http().delete(`/stores/${acme}/members/${h.userId}`), ana).expect(204);
    }
    const waiting = (await auth(http().get(`/stores/${acme}/invitations`), ana).expect(200))
      .body as { invitations: { id: string }[] };
    for (const i of waiting.invitations) {
      await auth(http().delete(`/stores/${acme}/invitations/${i.id}`), ana).expect(204);
    }
    await auth(http().delete(`/stores/${acme}/roles/${picker}`), ana).expect(204);
  });
});
