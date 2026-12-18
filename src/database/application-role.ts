import type { DataSource, EntityManager } from 'typeorm';

function identifier(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"';
}

async function setRolePassword(
  tx: EntityManager,
  name: string,
  password: string,
  exists: boolean,
): Promise<void> {
  // PostgreSQL utility statements need literals. Use PostgreSQL's own quoting.
  const command = exists ? 'ALTER ROLE' : 'CREATE ROLE';
  try {
    const [statement] = await tx.query<{ sql: string }[]>(
      `SELECT format('${command} %I LOGIN PASSWORD %L', $1::text, $2::text) AS sql`,
      [name, password],
    );
    await tx.query(statement.sql);
  } catch {
    // A query error can contain the password-bearing SQL statement.
    throw new Error(
      'Could not set the configured application-role credentials',
    );
  }
}

/** Database ACLs are shared by schemas. Serialize concurrent role setup/cleanup. */
export async function lockApplicationRoleGrants(
  tx: EntityManager,
): Promise<void> {
  await tx.query(
    "SELECT pg_advisory_xact_lock(hashtext('paylink.application-role-grants'))",
  );
}

/** Run as the schema owner after migrations, never with the API credentials. */
export async function configureApplicationRole(
  db: DataSource,
  appUser: string,
  password: string,
): Promise<void> {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(appUser) || appUser.startsWith('pg_')) {
    throw new Error(
      'DB_APP_USER must be a valid dedicated PostgreSQL role name',
    );
  }
  if (!password) throw new Error('DB_APP_PASSWORD is required');
  if (db.options.type !== 'postgres') {
    throw new Error('Application-role setup requires PostgreSQL');
  }
  if (password === db.options.password) {
    throw new Error(
      'Application and migration role passwords must be different',
    );
  }

  await db.transaction(async (tx) => {
    await lockApplicationRoleGrants(tx);
    const [location] = await tx.query<
      { owner: string; database: string; schema: string }[]
    >(
      'SELECT current_user AS owner, current_database() AS database, current_schema() AS schema',
    );
    if (appUser === location.owner) {
      throw new Error('Application and migration roles must be different');
    }
    const [role] = await tx.query<
      { privileged: boolean; member: boolean; owns: boolean; login: boolean }[]
    >(
      `SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls AS privileged,
              EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid) AS member,
              (
                EXISTS (SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=r.oid)
                OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspname=current_schema() AND nspowner=r.oid)
                OR EXISTS (
                  SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                  WHERE n.nspname=current_schema() AND c.relowner=r.oid
                )
              ) AS owns, rolcanlogin AS login
       FROM pg_roles r WHERE rolname=$1`,
      [appUser],
    );
    if (role && (role.privileged || role.member || role.owns || !role.login)) {
      throw new Error(
        'Application role must be a non-privileged login without role memberships or ownership',
      );
    }
    await setRolePassword(tx, appUser, password, Boolean(role));

    const app = identifier(appUser);
    const schema = identifier(location.schema);
    const database = identifier(location.database);
    await tx.query(`
      REVOKE CREATE ON DATABASE ${database} FROM ${app};
      GRANT CONNECT ON DATABASE ${database} TO ${app};
      REVOKE CREATE ON SCHEMA ${schema} FROM PUBLIC, ${app};
      GRANT USAGE ON SCHEMA ${schema} TO ${app};

      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${app};
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${app};
      REVOKE ALL ON TABLE ${schema}.ledger_entries, ${schema}.audit_records FROM PUBLIC, ${app};
      GRANT SELECT, INSERT ON TABLE ${schema}.ledger_entries, ${schema}.audit_records TO ${app};
      REVOKE INSERT, UPDATE, DELETE ON TABLE ${schema}.roles, ${schema}.permissions,
        ${schema}.role_permissions FROM ${app};
    `);

    const [migrationTable] = await tx.query<{ exists: boolean }[]>(
      'SELECT to_regclass($1) IS NOT NULL AS exists',
      [`${schema}.migrations`],
    );
    if (migrationTable.exists) {
      await tx.query(
        `REVOKE ALL ON TABLE ${schema}.migrations FROM PUBLIC, ${app}`,
      );
    }
    const [quotes] = await tx.query<{ exists: boolean }[]>(
      'SELECT to_regclass($1) IS NOT NULL AS exists',
      [`${schema}.wallet_fee_quotes`],
    );
    if (quotes.exists) {
      await tx.query(`
        REVOKE ALL ON TABLE ${schema}.wallet_fee_quotes FROM PUBLIC, ${app};
        GRANT SELECT, INSERT ON TABLE ${schema}.wallet_fee_quotes TO ${app};
      `);
    }
  });
}
