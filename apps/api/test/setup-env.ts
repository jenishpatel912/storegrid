import { loadLocalEnvFile } from '../src/config/env.js';

// End-to-end tests use the root .env locally (CI sets real variables),
// and always the separate test database, never the development one.
loadLocalEnvFile();
if (process.env.DATABASE_URL_TEST) process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
process.env.NODE_ENV = 'test';
