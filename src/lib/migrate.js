require('dotenv').config();
const fs = require('node:fs/promises');
const path = require('node:path');
const { pool } = require('./db');

async function migrate() {
  let client;
  let lockAcquired = false;
  try {
    client = await pool.connect();
    await client.query('SELECT pg_advisory_lock(hashtext($1), hashtext($2))', ['wayfinder-community', 'schema-migrations']);
    lockAcquired = true;
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    const dir = path.join(__dirname, '../../migrations');
    const files = (await fs.readdir(dir)).filter(name => /^\d+_[a-z0-9_-]+\.sql$/i.test(name)).sort();
    for (const name of files) {
      const { rowCount } = await client.query('SELECT 1 FROM schema_migrations WHERE name=$1', [name]);
      if (rowCount) continue;
      const sql = await fs.readFile(path.join(dir, name), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
        await client.query('COMMIT');
        console.log(`Applied ${name}`);
      } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    }
    console.log('Database migrations are up to date.');
  } catch (error) {
    const hints = {
      ENOTFOUND: 'Не вдалося знайти сервер PostgreSQL. Перевірте DATABASE_URL та DNS хостингу.',
      ECONNREFUSED: 'PostgreSQL відхилив з’єднання. Перевірте, що база запущена та приймає підключення.',
      ETIMEDOUT: 'Час очікування PostgreSQL вичерпано. Перевірте мережевий доступ до бази.',
      '28P01': 'PostgreSQL відхилив облікові дані з DATABASE_URL.',
      '3D000': 'Базу даних із DATABASE_URL не знайдено.'
    };
    console.error(`Migration failed${error.code ? ` [${error.code}]` : ''}: ${hints[error.code] || error.message}`);
    process.exitCode = 1;
  } finally {
    if (client && lockAcquired) await client.query('SELECT pg_advisory_unlock(hashtext($1), hashtext($2))', ['wayfinder-community', 'schema-migrations']).catch(() => {});
    client?.release();
    await pool.end().catch(() => {});
  }
}

migrate();
