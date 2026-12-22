#!/bin/sh
# Runs once, on the first start of an empty database volume.
# Creates the two login roles from the Step 4 plan and the app and test databases.
# Keep this file ASCII-only.
# No "set -e" here: the image may source this file into its own shell. ON_ERROR_STOP stops on SQL errors.

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_pw="$APP_OWNER_PASSWORD" \
  -v user_pw="$APP_USER_PASSWORD" <<'SQL'
-- app_owner: owns the tables, runs migrations. Never used by the running API.
CREATE ROLE app_owner LOGIN PASSWORD :'owner_pw';

-- app_user: the running API. Not an owner, no superuser, no BYPASSRLS,
-- so Row-Level Security always applies to it. Table rights are granted by migrations.
CREATE ROLE app_user LOGIN PASSWORD :'user_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

-- storegrid: development. storegrid_test: automated tests, wiped freely.
-- storegrid_shadow: scratch database Prisma uses during "migrate dev" to check migrations.
-- Pre-created because app_owner is not allowed to create databases.
CREATE DATABASE storegrid OWNER app_owner;
CREATE DATABASE storegrid_test OWNER app_owner;
CREATE DATABASE storegrid_shadow OWNER app_owner;

-- Nobody connects unless allowed by name. Includes the built-in "postgres" database,
-- which everyone may connect to by default.
REVOKE ALL ON DATABASE storegrid, storegrid_test, storegrid_shadow FROM PUBLIC;
GRANT CONNECT ON DATABASE storegrid_shadow TO app_owner;
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
GRANT CONNECT ON DATABASE storegrid, storegrid_test TO app_owner, app_user;
SQL

# In each database: app_user may use the public schema (to see tables), but not create objects in it.
for db in storegrid storegrid_test; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$db" <<'SQL'
GRANT USAGE ON SCHEMA public TO app_user;
SQL
done
