import { pool, ensureSchema } from '../server/db.js';
try {
  await ensureSchema({ force: true });
  console.log('Banco de dados da JJ Serviços preparado.');
} finally {
  await pool.end();
}
