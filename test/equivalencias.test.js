import test from 'node:test';
import assert from 'node:assert/strict';
import { equivalences, localAnalysis, localSuggestions } from '../server/equivalencias.js';

const job = {
  title: 'Operador de caixa',
  details: { hard: ['PDV'], soft: ['Proatividade'], desiredExperience: 1 },
};

test('relação local sugere equivalências de cargo e competências sem o Gemini', () => {
  const found = localSuggestions(job).map((s) => `${s.type}:${s.term}=${s.alias}`);
  assert.ok(found.includes('cargo:Operador de caixa=Caixa'));
  assert.ok(found.includes('competência:PDV=Ponto de venda'));
  assert.ok(found.includes('competência:Proatividade=Iniciativa'));
});

test('sem chave do Gemini a consulta segue pela relação local e avisa o motivo', async () => {
  const result = await equivalences(job, { apiKey: '' });
  assert.equal(result.source, 'local');
  assert.match(result.warning, /GEMINI_API_KEY/);
  assert.ok(result.suggestions.length >= 3);
  assert.deepEqual(result.approved, []);
});

test('com o Gemini disponível, as sugestões dele somam-se às locais sem repetir', async () => {
  const send = async () =>
    Response.json({
      candidates: [{
        finishReason: 'STOP',
        content: { parts: [{ text: JSON.stringify([
          { index: 0, aliases: ['Caixa', 'Operador de frente de loja'] },
        ]) }] },
      }],
    });
  const result = await equivalences(job, { apiKey: 'k', send });
  assert.equal(result.source, 'gemini');
  const aliases = result.suggestions.filter((s) => s.type === 'cargo').map((s) => s.alias);
  assert.equal(aliases.filter((a) => a === 'Caixa').length, 1);
  assert.ok(aliases.includes('Operador de frente de loja'));
});

test('análise por regras descreve competências e distância', () => {
  const text = localAnalysis({ required: ['Atendimento'], covered: ['PDV'], missing: ['Excel'], km: 3.2 });
  assert.match(text.competencias, /obrigatórias: Atendimento/);
  assert.match(text.competencias, /confirmar na entrevista: Excel/);
  assert.match(text.proximidade, /3,2 km.*bem perto/);
  assert.match(localAnalysis({ covered: [], missing: [], km: null }).proximidade, /desconhecida/);
});
