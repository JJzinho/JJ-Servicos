// Percorre o processo seletivo completo contra um PostgreSQL real.
// ATENÇÃO: o teste apaga os dados do schema jj. Use um banco descartável:
//   TEST_DATABASE_URL=postgresql://usuario@localhost:5432/jj_test npm test
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const databaseUrl = process.env.TEST_DATABASE_URL;

function checkDigits(base, weights) {
  const sum = [...base].reduce((t, n, i) => t + Number(n) * weights(i, base.length), 0);
  return sum;
}
function cpf(seed) {
  let digits = String(seed).padStart(9, '0');
  for (const length of [9, 10]) {
    const sum = checkDigits(digits, (i, n) => n + 1 - i);
    digits += ((sum * 10) % 11) % 10;
  }
  return digits;
}
function cnpj(seed) {
  let digits = String(seed).padStart(12, '0');
  for (const length of [12, 13]) {
    const sum = checkDigits(digits, (i, n) => 2 + ((n - 1 - i) % 8));
    const r = sum % 11;
    digits += r < 2 ? 0 : 11 - r;
  }
  return digits;
}
const address = {
  cep: '50030230', street: 'Rua do Bom Jesus', number: '10', complement: '',
  district: 'Recife', city: 'Recife', state: 'PE',
};

test('vaga: lista com pelo menos 5 perfis, convite, aceite e contato liberado', { skip: !databaseUrl && 'defina TEST_DATABASE_URL' }, async () => {
  process.env.DATABASE_URL = databaseUrl;
  const realFetch = globalThis.fetch;
  // As consultas de CEP não saem para a internet durante o teste.
  globalThis.fetch = (url, options) =>
    /brasilapi|viacep/.test(String(url))
      ? Promise.resolve(new Response(JSON.stringify({
          cep: address.cep, city: 'Recife', state: 'PE', street: address.street,
          neighborhood: 'Recife', location: { coordinates: { latitude: '-8.06', longitude: '-34.87' } },
        })))
      : realFetch(url, options);
  const { pool } = await import('../server/db.js');
  const { hashPassword } = await import('../server/auth.js');
  const { default: app } = await import('../server.js');
  await pool.query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  await pool.query('TRUNCATE jj.accounts CASCADE');
  await pool.query(
    "INSERT INTO jj.accounts(role,name,email,password_hash) VALUES ('admin','Equipe JJ','equipe@teste.dev',$1)",
    [await hashPassword('senha-da-equipe')],
  );
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  async function client(role, email, name) {
    let cookie = '';
    const call = async (path, method = 'GET', body = method === 'GET' ? undefined : {}) => {
      const response = await realFetch(url + '/api' + path, {
        method,
        headers: { cookie, ...(body && { 'content-type': 'application/json' }) },
        body: body && JSON.stringify(body),
      });
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie;
      const data = await response.json();
      return { status: response.status, data };
    };
    const auth = name
      ? await call('/register', 'POST', { role, email, name, password: 'senha-segura' })
      : await call('/login', 'POST', { role, email, password: 'senha-da-equipe' });
    assert.ok(auth.status < 300, JSON.stringify(auth.data));
    return call;
  }
  try {
    const company = await client('company', 'empresa@teste.dev', 'Padaria Boa');
    assert.equal((await company('/me', 'PUT', {
      name: 'Padaria Boa', cnpj: cnpj(112223330001), sector: 'Comércio',
      contact: 'Maria Souza', phone: '(81) 3333-4444', address,
    })).status, 200);
    const job = (await company('/jobs', 'POST', {
      title: 'Atendente', description: 'Atendimento no balcão.', schedule: 'Manhã',
      school: 'Médio', desiredExperience: 1, required: ['Atendimento'], hard: [], soft: [], address,
    })).data;

    const candidates = [];
    for (let i = 1; i <= 7; i++) {
      const call = await client('candidate', `c${i}@teste.dev`, `Candidato ${i}`);
      const saved = await call('/me', 'PUT', {
        name: `Candidato ${i}`, cpf: cpf(100000000 + i), phone: `(81) 9999${i}-000${i}`,
        school: 'Médio', availability: 'Manhã', hard: ['Atendimento'], soft: [],
        roles: [{ title: 'Atendente', years: i, summary: 'Atendimento ao público.' }],
        address, consent: true,
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
      candidates.push({ call, id: (await call('/me')).data.id });
    }

    const admin = await client('admin', 'equipe@teste.dev');
    const review = (await admin(`/jobs/${job.id}/review`)).data;
    assert.equal(review.length, 7);
    assert.ok(!('phone' in review[0].profile), 'a triagem não expõe o telefone');
    const ids = review.map((c) => c.id);
    assert.equal((await admin(`/jobs/${job.id}/publish`, 'POST', { candidates: ids.slice(0, 4) })).status, 400,
      'menos de 5 perfis é recusado quando há 5 ou mais compatíveis');
    assert.equal((await admin(`/jobs/${job.id}/publish`, 'POST', { candidates: ids.slice(0, 5) })).status, 200);

    // Antes do aceite a empresa não vê o contato.
    let list = (await company(`/jobs/${job.id}/shortlist`)).data;
    assert.equal(list.length, 5);
    assert.ok(list.every((c) => !c.phone && !c.email && !c.profile.phone));
    assert.match((await company('/notices')).data[0].message, /lista da vaga Atendente está pronta/);

    const first = candidates.find((c) => c.id === list[0].id);
    const second = candidates.find((c) => c.id === list[1].id);
    assert.equal((await first.call(`/jobs/${job.id}/respond`, 'POST', { accept: true })).status, 409,
      'sem convite não há o que aceitar');
    assert.equal((await company(`/jobs/${job.id}/stage`, 'PUT', { candidate: first.id, stage: 'Entrevista' })).status, 409);
    for (const c of [first, second])
      assert.equal((await company(`/jobs/${job.id}/invite`, 'POST', { candidate: c.id })).status, 200);
    assert.equal((await company(`/jobs/${job.id}/invite`, 'POST', { candidate: first.id })).status, 409);

    let seen = (await first.call('/jobs')).data.find((j) => j.id === job.id);
    assert.ok(seen.invited_at && !seen.company_contact);
    assert.equal((await first.call(`/jobs/${job.id}/respond`, 'POST', { accept: true })).status, 200);
    assert.equal((await second.call(`/jobs/${job.id}/respond`, 'POST', { accept: false })).status, 200);

    seen = (await first.call('/jobs')).data.find((j) => j.id === job.id);
    assert.deepEqual(seen.company_contact, { name: 'Maria Souza', phone: '(81) 3333-4444' });
    list = (await company(`/jobs/${job.id}/shortlist`)).data;
    assert.equal(list[0].response, 'accepted');
    assert.equal(list[0].email, `c${candidates.indexOf(first) + 1}@teste.dev`);
    assert.ok(list[0].phone);
    assert.equal(list[1].response, 'declined');
    assert.ok(!list[1].phone);
    assert.equal((await company(`/jobs/${job.id}/stage`, 'PUT', { candidate: first.id, stage: 'Entrevista' })).status, 200);

    // Retirada da autorização: o perfil aparece como indisponível e a empresa é avisada.
    const third = candidates.find((c) => c.id === list[2].id);
    const profile = (await third.call('/me')).data;
    await third.call('/me', 'PUT', { ...profile.profile, name: profile.name, consent: false });
    list = (await company(`/jobs/${job.id}/shortlist`)).data;
    assert.deepEqual(list[2], { id: third.id, position: 3, available: false });
    assert.match((await company('/notices')).data[0].message, /não está mais disponível/);

    // Novos perfis: os não convidados saem, os convidados ficam e a triagem recomeça sem repetir ninguém.
    assert.equal((await company(`/jobs/${job.id}/reopen`, 'POST')).status, 200);
    list = (await company(`/jobs/${job.id}/shortlist`)).data;
    assert.deepEqual(list.map((c) => c.id), [first.id, second.id]);
    const again = (await admin(`/jobs/${job.id}/review`)).data;
    assert.equal(again.length, 4, '7 perfis - 2 mantidos - 1 sem autorização');
    assert.equal((await admin(`/jobs/${job.id}/publish`, 'POST', { candidates: again.slice(0, 3).map((c) => c.id) })).status, 400,
      'com menos de 5 compatíveis, a lista precisa incluir todos');
    assert.equal((await admin(`/jobs/${job.id}/publish`, 'POST', { candidates: again.map((c) => c.id) })).status, 200);
    list = (await company(`/jobs/${job.id}/shortlist`)).data;
    assert.deepEqual(list.map((c) => c.position), [1, 2, 3, 4, 5, 6]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
    globalThis.fetch = realFetch;
  }
});
