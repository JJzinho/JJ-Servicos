// Percorre o processo seletivo completo contra um PostgreSQL real.
// ATENÇÃO: o teste apaga os dados do schema jj. Use um banco descartável:
//   TEST_DATABASE_URL=postgresql://usuario@localhost:5432/jj_test npm test
import assert from 'node:assert/strict';
import { once } from 'node:events';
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

test('vaga: lista de até 5 perfis, recusa, convite, aceite e contato liberado', { skip: !databaseUrl && 'defina TEST_DATABASE_URL' }, async () => {
  process.env.DATABASE_URL = databaseUrl;
  delete process.env.GEMINI_API_KEY;
  const realFetch = globalThis.fetch;
  // As consultas de CEP não saem para a internet durante o teste.
  globalThis.fetch = (url, options) =>
    /brasilapi|viacep/.test(String(url))
      ? Promise.resolve(new Response(JSON.stringify({
          cep: address.cep, city: 'Recife', state: 'PE', street: address.street,
          neighborhood: 'Recife', location: { coordinates: { latitude: '-8.06', longitude: '-34.87' } },
        })))
      : realFetch(url, options);
  const { pool, ensureSchema } = await import('../server/db.js');
  const { hashPassword } = await import('../server/auth.js');
  const { default: app } = await import('../server.js');
  await ensureSchema();
  await pool.query('TRUNCATE jj.accounts CASCADE');
  // Reproduz instalações antigas com índices que bloqueavam documentos repetidos.
  await pool.query(`CREATE UNIQUE INDEX legacy_cpf ON jj.accounts ((profile->>'cpf'));
    CREATE UNIQUE INDEX legacy_cnpj ON jj.accounts ((profile->>'cnpj'));`);
  const { schema } = await import('../server/schema.js');
  await pool.query(schema);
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
    const duplicateCompany = await client('company', 'outra-empresa@teste.dev', 'Outra empresa');
    const companyData = (await company('/me')).data;
    assert.equal((await duplicateCompany('/me', 'PUT', {
      ...companyData.profile, name: 'Outra empresa',
    })).status, 200, 'empresas diferentes podem usar o mesmo CNPJ');
    assert.equal((await duplicateCompany('/me', 'PUT', {
      ...companyData.profile, name: 'Empresa alterada', contact: 'Contato alterado',
    })).status, 200);
    assert.equal((await duplicateCompany('/me')).data.name, 'Empresa alterada');
    const candidates = [];
    for (let i = 1; i <= 7; i++) {
      const call = await client('candidate', `c${i}@teste.dev`, `Candidato ${i}`);
      const saved = await call('/me', 'PUT', {
        name: `Candidato ${i}`, cpf: '111.111.111-11', phone: `(81) 9999${i}-000${i}`,
        school: 'Médio', availability: 'Manhã', hard: ['Atendimento'], soft: [],
        roles: [{ title: 'Atendente', years: i, summary: 'Atendimento ao público.' }],
        address, consent: true,
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
      candidates.push({ call, id: (await call('/me')).data.id });
    }

    const candidateBefore = (await candidates[0].call('/me')).data;
    assert.equal((await candidates[0].call('/me', 'PUT', {
      ...candidateBefore.profile, name: 'Nome alterado', phone: '(81) 3333-4444', consent: true,
    })).status, 200);
    const candidateAfter = (await candidates[0].call('/me')).data;
    assert.equal(candidateAfter.name, 'Nome alterado');
    assert.equal(candidateAfter.profile.cpf, '11111111111');
    assert.equal(candidateAfter.profile.phone, '(81) 3333-4444');
    // Campo opcional "sobre você" chega à empresa junto com o perfil.
    const me = (await candidates[0].call('/me')).data;
    assert.equal((await candidates[0].call('/me', 'PUT', {
      ...me.profile, name: me.name, consent: true, about: 'Gosto de lidar com o público.',
    })).status, 200);

    const job = (await company('/jobs', 'POST', {
      title: 'Atendente', description: 'Atendimento no balcão.', schedule: 'Manhã',
      school: 'Médio', desiredExperience: 1, required: ['Atendimento'], hard: [], soft: [], address,
    })).data;


    let list = (await company(`/jobs/${job.id}/shortlist`)).data;
    assert.equal(list.length, 5);
    assert.ok(list.every(c => !c.phone && !c.email && !c.profile.phone));
    for (const candidate of candidates) {
      assert.equal((await candidate.call('/jobs')).data.length, 0, 'sem convite, a vaga fica oculta');
      assert.equal((await candidate.call('/notices')).data.length, 0, 'a recomendação não avisa o candidato');
      assert.equal((await candidate.call(`/jobs/${job.id}/interest`, 'POST')).status, 403);
    }
    // A abertura já gera cinco recomendações sem intervenção da equipe.
    const secondJob = (await company('/jobs', 'POST', {
      title: 'Atendente', description: 'Atendimento ao público', schedule: 'Manhã',
      school: 'Médio', desiredExperience: 1, required: ['Atendimento'], hard: [], soft: [], address,
    })).data;
    assert.equal((await company(`/jobs/${secondJob.id}/shortlist`)).data.length, 5);
    const first = candidates.find((c) => c.id === list[0].id);
    const second = candidates.find((c) => c.id === list[1].id);
    assert.equal((await first.call(`/jobs/${job.id}/respond`, 'POST', { accept: true })).status, 404,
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

    // A empresa recusa um perfil não convidado; convidados não podem ser recusados.
    assert.equal((await company(`/jobs/${job.id}/reject`, 'POST', { candidate: first.id })).status, 409);
    assert.equal((await company(`/jobs/${job.id}/reject`, 'POST', { candidate: list[3].id })).status, 200);
    assert.equal((await company(`/jobs/${job.id}/invite`, 'POST', { candidate: list[3].id })).status, 409);


    // Reposição automática, respeitando o limite e os candidatos disponíveis.
    list = (await company(`/jobs/${job.id}/shortlist`)).data;
    assert.equal(list.length, 7);
    assert.equal(list.filter(c => c.available !== false && !c.rejected_at && c.response !== 'declined').length, 4);
    assert.equal((await company(`/jobs/${job.id}/shortlist`)).data.length, 7, 'reabrir a lista não duplica perfis');

  } finally {
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
    globalThis.fetch = realFetch;
  }
});
