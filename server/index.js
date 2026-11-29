import app from '../server.js';
import { ensureSchema, pool } from './db.js';

try {
  await ensureSchema();
  const port = Number(process.env.PORT || 3000);
  app.listen(port, '127.0.0.1', () =>
    console.log('JJ Serviços em http://localhost:' + port),
  );
} catch (err) {
  console.error(
    'Banco indisponível. Confira DATABASE_URL e execute npm run db:setup.',
    err.code || err.name,
  );
  await pool.end();
  process.exitCode = 1;
}
