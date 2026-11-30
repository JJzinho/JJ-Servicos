// Estrutura do banco. Fica em um módulo JavaScript para entrar no pacote da Vercel.
// Pode ser aplicada várias vezes. Ao mudar a estrutura, atualize schemaVersion.
export const schemaVersion = 'jj-servicos 2026-11-30 documentos repetidos';

export const schema = `CREATE SCHEMA IF NOT EXISTS jj;
REVOKE ALL ON SCHEMA jj FROM PUBLIC;

CREATE TABLE IF NOT EXISTS jj.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role text NOT NULL CHECK (role IN ('candidate', 'company', 'admin')),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  name text NOT NULL,
  profile jsonb NOT NULL DEFAULT '{}',
  consent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS jj.sessions (
  token_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES jj.accounts ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON jj.sessions(expires_at);

CREATE TABLE IF NOT EXISTS jj.jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES jj.accounts ON DELETE CASCADE,
  title text NOT NULL,
  details jsonb NOT NULL,
  status text NOT NULL DEFAULT 'triagem' CHECK (status IN ('triagem','sent','closed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS jobs_company ON jj.jobs(company_id);

CREATE TABLE IF NOT EXISTS jj.interests (
  job_id uuid NOT NULL REFERENCES jj.jobs ON DELETE CASCADE,
  candidate_id uuid NOT NULL REFERENCES jj.accounts ON DELETE CASCADE,
  PRIMARY KEY (job_id, candidate_id)
);

CREATE TABLE IF NOT EXISTS jj.selections (
  job_id uuid NOT NULL REFERENCES jj.jobs ON DELETE CASCADE,
  candidate_id uuid NOT NULL REFERENCES jj.accounts ON DELETE CASCADE,
  position smallint NOT NULL CHECK (position >= 1),
  score smallint NOT NULL CHECK (score BETWEEN 0 AND 100),
  stage text NOT NULL DEFAULT 'Pré-selecionado' CHECK (stage IN ('Pré-selecionado','Entrevista','Contratado','Não selecionado')),
  PRIMARY KEY (job_id, candidate_id),
  UNIQUE (job_id, position)
);
CREATE INDEX IF NOT EXISTS selections_candidate ON jj.selections(candidate_id);

CREATE TABLE IF NOT EXISTS jj.notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES jj.accounts ON DELETE CASCADE,
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
-- Os avisos passaram a atender candidatos e empresas.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema='jj' AND table_name='notices' AND column_name='candidate_id') THEN
    ALTER TABLE jj.notices RENAME COLUMN candidate_id TO account_id;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS notices_candidate ON jj.notices(account_id, created_at DESC);

-- Compatível com instalações anteriores. As listas já enviadas mantêm suas notas.
ALTER TABLE jj.jobs ADD COLUMN IF NOT EXISTS ai_match jsonb;
ALTER TABLE jj.selections ADD COLUMN IF NOT EXISTS ai_evidence jsonb NOT NULL DEFAULT '[]';

-- Remove a regra antiga e índices equivalentes instalados com outros nomes.
-- O CPF e o CNPJ permanecem dados de cadastro, sem unicidade entre contas.
DROP INDEX IF EXISTS jj.accounts_candidate_cpf;
DO $$ DECLARE document_index record;
BEGIN
  FOR document_index IN
    SELECT idx.indexrelid::regclass AS index_name
    FROM pg_index idx
    WHERE idx.indrelid = 'jj.accounts'::regclass
      AND idx.indisunique AND NOT idx.indisprimary
      AND pg_get_expr(idx.indexprs, idx.indrelid) ~ '''(cpf|cnpj)'''
  LOOP
    EXECUTE format('DROP INDEX %s', document_index.index_name);
  END LOOP;
END $$;
ALTER TABLE jj.selections ADD COLUMN IF NOT EXISTS match_facts jsonb;

-- Lista de até cinco perfis ativos, com substitutos de triagem na mesma vaga.
ALTER TABLE jj.selections DROP CONSTRAINT IF EXISTS selections_position_check;
ALTER TABLE jj.selections ADD CONSTRAINT selections_position_check CHECK (position >= 1);
-- Convite da empresa e resposta do candidato. O contato só é liberado após o aceite.
ALTER TABLE jj.selections ADD COLUMN IF NOT EXISTS invited_at timestamptz;
ALTER TABLE jj.selections ADD COLUMN IF NOT EXISTS response text;
ALTER TABLE jj.selections ADD COLUMN IF NOT EXISTS responded_at timestamptz;
-- A empresa pode recusar um perfil da lista antes de convidá-lo.
ALTER TABLE jj.selections ADD COLUMN IF NOT EXISTS rejected_at timestamptz;
ALTER TABLE jj.selections DROP CONSTRAINT IF EXISTS selections_response_check;
ALTER TABLE jj.selections ADD CONSTRAINT selections_response_check
  CHECK (response IN ('accepted','declined') AND invited_at IS NOT NULL OR response IS NULL);
-- Marca uma consulta ao Gemini em andamento, válida entre instâncias do servidor.
ALTER TABLE jj.jobs ADD COLUMN IF NOT EXISTS ai_pending_at timestamptz;

-- Marca a versão aplicada. O servidor compara este texto antes de atualizar o banco.
COMMENT ON SCHEMA jj IS 'jj-servicos 2026-11-30 documentos repetidos';
`;
