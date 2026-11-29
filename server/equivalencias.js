// Plano B da triagem: relação local de equivalências e análise por regras.
// Funciona sem chave, sem cota e sem internet. Quando o Gemini responde,
// as sugestões dele são somadas às desta relação, e a equipe aprova as duas.
import { randomUUID } from 'node:crypto';
import { normalize } from './domain.js';
import {
  GeminiUnavailable,
  interpretFit,
  jobTerms,
  suggestTerms,
} from './gemini.js';

// Cada grupo reúne nomes usados no Brasil para a mesma função ou competência.
export const relation = {
  cargo: [
    ['Atendente de loja', 'Atendente', 'Balconista', 'Atendente de balcão', 'Assistente de atendimento'],
    ['Operador de caixa', 'Caixa', 'Operador de checkout', 'Atendente de caixa'],
    ['Auxiliar administrativo', 'Assistente administrativo', 'Auxiliar de escritório'],
    ['Recepcionista', 'Atendente de recepção', 'Assistente de recepção'],
    ['Vendedor', 'Vendedora', 'Consultor de vendas', 'Atendente comercial'],
    ['Repositor', 'Repositor de mercadorias', 'Repositor de loja'],
    ['Estoquista', 'Almoxarife', 'Auxiliar de estoque', 'Auxiliar de almoxarifado'],
    ['Auxiliar de logística', 'Auxiliar de expedição', 'Separador de mercadorias'],
    ['Auxiliar de cozinha', 'Ajudante de cozinha', 'Auxiliar de cozinheiro'],
    ['Garçom', 'Garçonete', 'Atendente de mesa'],
    ['Auxiliar de serviços gerais', 'Auxiliar de limpeza', 'Agente de limpeza'],
  ],
  competência: [
    ['Atendimento ao cliente', 'Atendimento', 'Atendimento ao público', 'Relacionamento com o cliente'],
    ['Ponto de venda', 'PDV', 'Sistema de PDV'],
    ['Operação de caixa', 'Frente de caixa', 'Fechamento de caixa'],
    ['Informática básica', 'Informática', 'Pacote Office', 'Computação básica'],
    ['Excel', 'Microsoft Excel', 'Planilhas eletrônicas', 'Planilhas'],
    ['Controle de estoque', 'Gestão de estoque', 'Inventário', 'Controle de inventário'],
    ['Vendas', 'Técnicas de vendas', 'Negociação de vendas'],
    ['Organização de documentos', 'Arquivo', 'Arquivamento de documentos', 'Gestão de documentos'],
    ['Emissão de notas fiscais', 'Emissão de NF-e', 'Nota fiscal eletrônica', 'Faturamento'],
    ['Preparo de alimentos', 'Manipulação de alimentos', 'Produção de alimentos'],
    ['Separação de pedidos', 'Picking', 'Separação de mercadorias'],
    ['Higienização de ambientes', 'Limpeza', 'Limpeza e conservação', 'Higienização'],
    ['Comunicação', 'Boa comunicação', 'Comunicação clara'],
    ['Organização', 'Senso de organização'],
    ['Trabalho em equipe', 'Colaboração', 'Espírito de equipe'],
    ['Pontualidade', 'Assiduidade'],
    ['Proatividade', 'Iniciativa'],
    ['Atenção aos detalhes', 'Atenção', 'Cuidado com detalhes'],
    ['Adaptabilidade', 'Flexibilidade'],
    ['Resolução de problemas', 'Solução de problemas'],
    ['Empatia', 'Escuta ativa'],
    ['Responsabilidade', 'Comprometimento'],
  ],
};

export function localSuggestions(job) {
  const suggestions = [];
  for (const { type, term } of jobTerms(job)) {
    const group = relation[type]?.find((names) =>
      names.some((name) => normalize(name) === normalize(term)),
    );
    for (const alias of group ?? [])
      if (normalize(alias) !== normalize(term))
        suggestions.push({ type, term, alias });
  }
  return suggestions;
}

// Relação local sempre; Gemini quando disponível. Repetições são descartadas.
export async function equivalences(job, options = {}) {
  const local = localSuggestions(job);
  let gemini = { suggestions: [] },
    warning;
  try {
    gemini = await suggestTerms(job, options);
  } catch (error) {
    if (!(error instanceof GeminiUnavailable)) throw error;
    warning = error.message;
  }
  const seen = new Set(),
    suggestions = [];
  for (const item of [...local, ...gemini.suggestions]) {
    const key = [item.type, item.term, item.alias].map(normalize).join('|');
    if (!seen.has(key)) suggestions.push(item);
    seen.add(key);
  }
  return {
    model: warning ? 'local' : gemini.model,
    source: warning ? 'local' : 'gemini',
    ...(warning && { warning }),
    version: randomUUID(),
    suggestions,
    approved: [],
  };
}

const list = (items) =>
  items.length > 1
    ? items.slice(0, -1).join(', ') + ' e ' + items.at(-1)
    : items[0];

export function localAnalysis(facts) {
  const required = facts.required ?? [],
    covered = facts.covered ?? [],
    missing = facts.missing ?? [];
  const skills = [
    required.length
      ? `Atende às competências obrigatórias: ${list(required)}.`
      : 'A vaga não tem competências obrigatórias.',
    covered.length
      ? `Das desejáveis, informou ${list(covered)}.`
      : missing.length
        ? 'Não informou nenhuma das competências desejáveis.'
        : '',
    missing.length ? `Vale confirmar na entrevista: ${list(missing)}.` : '',
  ];
  const km = facts.km;
  const distance =
    km == null
      ? 'Distância desconhecida: faltam as coordenadas de um dos CEPs.'
      : `Cerca de ${Number(km).toLocaleString('pt-BR')} km em linha reta do local de trabalho, ${
          km <= 5 ? 'bem perto' : km <= 15 ? 'distância moderada' : km <= 30 ? 'distante' : 'muito distante'
        }.`;
  return {
    competencias: skills.filter(Boolean).join(' '),
    proximidade: distance,
  };
}

export async function analysis(facts, options = {}) {
  try {
    return { ...(await interpretFit(facts, options)), source: 'gemini' };
  } catch (error) {
    if (!(error instanceof GeminiUnavailable)) throw error;
    return { ...localAnalysis(facts), source: 'local' };
  }
}
