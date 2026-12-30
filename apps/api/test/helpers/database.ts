import { Client } from 'pg';

// Rows created by migrations (the permission catalog, Super Admin role) are kept. Platform roles
// are then put back as the migration made them (below).
const KEEP = new Set([
  '_prisma_migrations',
  'permissions',
  'platform_roles',
  'platform_role_permissions',
]);

/**
 * Empties the test database between tests. Runs as the table owner, because the API's own
 * login (app_user) is deliberately not allowed to delete stores or users.
 * TRUNCATE is not filtered by Row-Level Security, so it clears every store at once.
 */
export async function resetTestDatabase(): Promise<void> {
  const url = process.env.DATABASE_URL_TEST_OWNER;
  if (!url) throw new Error('DATABASE_URL_TEST_OWNER is not set');
  if (!url.includes('_test'))
    throw new Error('Refusing to empty a database that is not a test database');

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    );
    const tables = rows.map((r) => r.tablename).filter((t) => !KEEP.has(t));
    await client.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} CASCADE`);
    // Platform roles back to what the migration made: only Super Admin, with every platform
    // permission. A test (or a mutation check) that changed or added roles leaves no trace.
    await client.query(`DELETE FROM platform_roles WHERE NOT is_system`); // their permissions too (CASCADE)
    await client.query(`UPDATE platform_roles SET name = 'Super Admin' WHERE is_system`);
    await client.query(`
      INSERT INTO platform_role_permissions (role_id, permission_key)
      SELECT r.id, p.key FROM platform_roles r CROSS JOIN permissions p
      WHERE r.is_system AND p.scope = 'platform'
      ON CONFLICT DO NOTHING`);
  } finally {
    await client.end();
  }
}
