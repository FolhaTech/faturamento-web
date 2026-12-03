import { ensureSchema, getDb } from "../db";
import type { Colaborador, DadosColaborador, TipoSaldoFerias } from "../types";

interface Row {
  matricula: number;
  nome: string;
  situacao: string | null;
  cod_servico: number | null;
  descricao_servico: string | null;
  salario: number;
  admissao: string | null;
  data_demissao: string | null;
  dados: string;
  saldo_ferias: number;
  saldo_um_terco: number;
  cc: string | null;
}

function toColaborador(row: Row): Colaborador {
  return {
    matricula: row.matricula,
    nome: row.nome,
    situacao: row.situacao,
    codServico: row.cod_servico,
    descricaoServico: row.descricao_servico,
    salario: row.salario,
    admissao: row.admissao,
    dataDemissao: row.data_demissao,
    dados: JSON.parse(row.dados) as DadosColaborador,
    saldoFerias: row.saldo_ferias,
    saldoUmTerco: row.saldo_um_terco,
    cc: row.cc,
  };
}

const COLUNA_SALDO: Record<TipoSaldoFerias, "saldo_ferias" | "saldo_um_terco"> = {
  ferias: "saldo_ferias",
  terco: "saldo_um_terco",
};

export interface ListColaboradoresOptions {
  busca?: string;
  situacao?: string;
  /** Cód Emp — código da empresa do grupo (dentro de dados, não promovido a coluna). */
  codEmp?: string;
  /** Descrição cargo (dentro de dados). */
  descricaoCargo?: string;
  /**
   * Código do Tomador (coluna cod_servico) — não usar o texto de descricao_servico para filtrar:
   * o mesmo nome (ex. "ITAU UNIBANCO S.A") pode corresponder a mais de um Tomador (contratos/FPAS
   * diferentes), e só o código separa esses casos corretamente.
   */
  codServico?: number;
  /** Descrição Dpto (dentro de dados). */
  descricaoDpto?: string;
  /** Descrição Ccusto — centro de custo (dentro de dados). */
  descricaoCcusto?: string;
  page?: number;
  pageSize?: number;
}

export interface ListColaboradoresResult {
  items: Colaborador[];
  total: number;
  page: number;
  pageSize: number;
}

export async function listColaboradores(opts: ListColaboradoresOptions = {}): Promise<ListColaboradoresResult> {
  await ensureSchema();
  const sql = getDb();
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, opts.pageSize ?? 25));
  const busca = opts.busca?.trim() || null;
  const situacao = opts.situacao?.trim() || null;
  const codEmp = opts.codEmp?.trim() || null;
  const descricaoCargo = opts.descricaoCargo?.trim() || null;
  const codServico = opts.codServico ?? null;
  const descricaoDpto = opts.descricaoDpto?.trim() || null;
  const descricaoCcusto = opts.descricaoCcusto?.trim() || null;

  const [{ n: total }] = await sql<{ n: number }[]>`
    SELECT COUNT(*)::int as n FROM colaboradores
    WHERE (${busca}::text IS NULL OR nome ILIKE '%' || ${busca} || '%' OR CAST(matricula AS TEXT) LIKE '%' || ${busca} || '%')
      AND (${situacao}::text IS NULL OR situacao = ${situacao})
      AND (${codEmp}::text IS NULL OR dados::jsonb ->> 'cod_emp' = ${codEmp})
      AND (${descricaoCargo}::text IS NULL OR dados::jsonb ->> 'descricao_cargo' = ${descricaoCargo})
      AND (${codServico}::int IS NULL OR cod_servico = ${codServico})
      AND (${descricaoDpto}::text IS NULL OR dados::jsonb ->> 'descricao_dpto' = ${descricaoDpto})
      AND (${descricaoCcusto}::text IS NULL OR dados::jsonb ->> 'descricao_ccusto' = ${descricaoCcusto})
  `;

  const rows = await sql<Row[]>`
    SELECT * FROM colaboradores
    WHERE (${busca}::text IS NULL OR nome ILIKE '%' || ${busca} || '%' OR CAST(matricula AS TEXT) LIKE '%' || ${busca} || '%')
      AND (${situacao}::text IS NULL OR situacao = ${situacao})
      AND (${codEmp}::text IS NULL OR dados::jsonb ->> 'cod_emp' = ${codEmp})
      AND (${descricaoCargo}::text IS NULL OR dados::jsonb ->> 'descricao_cargo' = ${descricaoCargo})
      AND (${codServico}::int IS NULL OR cod_servico = ${codServico})
      AND (${descricaoDpto}::text IS NULL OR dados::jsonb ->> 'descricao_dpto' = ${descricaoDpto})
      AND (${descricaoCcusto}::text IS NULL OR dados::jsonb ->> 'descricao_ccusto' = ${descricaoCcusto})
    ORDER BY nome
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
  `;

  return { items: rows.map(toColaborador), total, page, pageSize };
}

export async function getColaborador(matricula: number): Promise<Colaborador | null> {
  await ensureSchema();
  const rows = await getDb()<Row[]>`SELECT * FROM colaboradores WHERE matricula = ${matricula}`;
  return rows[0] ? toColaborador(rows[0]) : null;
}

/** Busca em lote por matrícula — usado pelo motor de cálculo para não fazer N consultas por lançamento. */
export async function getColaboradoresPorMatriculas(matriculas: number[]): Promise<Map<number, Colaborador>> {
  const map = new Map<number, Colaborador>();
  const unicos = [...new Set(matriculas)];
  if (unicos.length === 0) return map;

  await ensureSchema();
  const sql = getDb();
  const rows = await sql<Row[]>`SELECT * FROM colaboradores WHERE matricula IN ${sql(unicos)}`;
  for (const row of rows) map.set(row.matricula, toColaborador(row));
  return map;
}

export interface ColaboradorInput {
  matricula: number;
  dados: DadosColaborador;
}

function asNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function asStr(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  return String(v);
}

export async function upsertColaborador(input: ColaboradorInput): Promise<Colaborador> {
  await ensureSchema();
  const dados = input.dados;
  const nome = asStr(dados.nome) ?? "";
  const situacao = asStr(dados.situacao);
  const codServicoRaw = dados.cod_servico;
  const codServico = codServicoRaw !== null && codServicoRaw !== undefined && codServicoRaw !== "" ? asNum(codServicoRaw) : null;
  const descricaoServico = asStr(dados.descricao_servico);
  const salario = asNum(dados.salario);
  const admissao = asStr(dados.admissao);
  const dataDemissao = asStr(dados.data_demissao);

  await getDb()`
    INSERT INTO colaboradores (matricula, nome, situacao, cod_servico, descricao_servico, salario, admissao, data_demissao, dados)
    VALUES (${input.matricula}, ${nome}, ${situacao}, ${codServico}, ${descricaoServico}, ${salario}, ${admissao}, ${dataDemissao}, ${JSON.stringify(dados)})
    ON CONFLICT (matricula) DO UPDATE SET
      nome = excluded.nome, situacao = excluded.situacao, cod_servico = excluded.cod_servico,
      descricao_servico = excluded.descricao_servico, salario = excluded.salario,
      admissao = excluded.admissao, data_demissao = excluded.data_demissao, dados = excluded.dados
  `;

  return (await getColaborador(input.matricula))!;
}

/**
 * Grava no cadastro (dados.valor_rescisao, campo "Rescisão" do colaborador) o valor da rescisão de cada matrícula — ver valoresRescisaoPorMatricula
 * em calc/rescisao.ts. `matriculasDaCompetencia` = quem veio no arquivo: quem está nele e não tem verba de rescisão tem o campo limpo (o reenvio
 * corrige um valor antigo); quem não veio no arquivo não é tocado. Só mexe no JSON `dados`, nunca em Tomador, Centro de Custo ou situação.
 */
export async function salvarValoresRescisao(valores: Map<number, number>, matriculasDaCompetencia: number[]): Promise<void> {
  const matriculas = [...new Set(matriculasDaCompetencia)];
  if (matriculas.length === 0) return;
  await ensureSchema();
  await getDb()`
    UPDATE colaboradores c
    SET dados = (c.dados::jsonb || jsonb_build_object('valor_rescisao', v.valor))::text
    FROM unnest(${matriculas}::int[], ${matriculas.map((m) => valores.get(m) ?? null)}::double precision[]) AS v(matricula, valor)
    WHERE c.matricula = v.matricula
      AND (c.dados::jsonb -> 'valor_rescisao') IS DISTINCT FROM to_jsonb(v.valor)
  `;
}

/** Importa por matrícula em uma transação: o que o arquivo traz sobrescreve o cadastro (ver CAMPOS_NUNCA_LIMPAR em xlsx/parseEmpregados.ts); colunas que a planilha não tem são preservadas. */
export async function importarColaboradoresEmLote(cadastros: ColaboradorInput[]) {
  await ensureSchema();
  return getDb().begin(async (sql) => {
    // O Tomador (Cód Serviço) do colaborador já cadastrado SÓ muda quando a planilha o põe num Tomador de OUTRO regime (FPAS diferente:
    // Terceiro 515 <-> Temporário 655). Qualquer outra diferença de código (outro contrato do mesmo regime, cliente diferente, vazio)
    // é ignorada — o Tomador e a descrição de serviço dele ficam como estão. Colaborador novo entra com o Tomador da planilha.
    const antes = await sql<{ matricula: number; nome: string; cod_servico: number | null }[]>`
      SELECT matricula, nome, cod_servico FROM colaboradores WHERE matricula = ANY(${cadastros.map((c) => c.matricula)}::int[])
    `;
    const fpasPorTomador = new Map((await sql<{ codigo: number; fpas: number }[]>`SELECT codigo, fpas FROM tomadores`).map((t) => [t.codigo, t.fpas]));
    const codigoAntes = new Map(antes.map((a) => [a.matricula, a]));
    const tomadoresTrocados: { matricula: number; nome: string; de: number; para: number }[] = [];
    const cadastrosFinais = cadastros.map((c) => {
      const anterior = codigoAntes.get(c.matricula);
      if (!anterior) return c;
      const novo = typeof c.dados.cod_servico === "number" ? c.dados.cod_servico : null;
      const fpasAntes = anterior.cod_servico !== null ? fpasPorTomador.get(anterior.cod_servico) : undefined;
      const fpasNovo = novo !== null ? fpasPorTomador.get(novo) : undefined;
      if (novo !== null && anterior.cod_servico !== null && novo !== anterior.cod_servico && fpasAntes !== undefined && fpasNovo !== undefined && fpasAntes !== fpasNovo) {
        tomadoresTrocados.push({ matricula: c.matricula, nome: anterior.nome, de: anterior.cod_servico, para: novo });
        return c;
      }
      const { cod_servico: _codServico, descricao_servico: _descricaoServico, ...semTomador } = c.dados;
      return { ...c, dados: semTomador };
    });
    const entrada = JSON.stringify(cadastrosFinais);
    const inseridos = await sql`
      INSERT INTO colaboradores (matricula, nome, situacao, salario, admissao, data_demissao, cod_servico, descricao_servico, dados)
      SELECT matricula, dados->>'nome', dados->>'situacao', COALESCE((dados->>'salario')::double precision, 0),
        dados->>'admissao', dados->>'data_demissao',
        CASE WHEN dados->>'cod_servico' ~ '^[0-9]+$' THEN (dados->>'cod_servico')::int END, dados->>'descricao_servico', dados::text
      FROM jsonb_to_recordset(${entrada}::text::jsonb) AS entrada(matricula integer, dados jsonb)
      ORDER BY matricula
      ON CONFLICT (matricula) DO NOTHING
      RETURNING matricula
    `;
    const atualizados = await sql`
      UPDATE colaboradores c SET
        nome = COALESCE(e.dados->>'nome', c.nome),
        situacao = COALESCE(e.dados->>'situacao', c.situacao),
        salario = COALESCE((e.dados->>'salario')::double precision, c.salario),
        admissao = COALESCE(e.dados->>'admissao', c.admissao),
        data_demissao = CASE WHEN e.dados ? 'data_demissao' THEN e.dados->>'data_demissao' ELSE c.data_demissao END,
        cod_servico = COALESCE(CASE WHEN e.dados->>'cod_servico' ~ '^[0-9]+$' THEN (e.dados->>'cod_servico')::int END, c.cod_servico),
        descricao_servico = COALESCE(e.dados->>'descricao_servico', c.descricao_servico),
        dados = (c.dados::jsonb || e.dados)::text
      FROM jsonb_to_recordset(${entrada}::text::jsonb) AS e(matricula integer, dados jsonb)
      WHERE c.matricula = e.matricula AND (
        c.dados::jsonb IS DISTINCT FROM c.dados::jsonb || e.dados
        OR c.nome IS DISTINCT FROM COALESCE(e.dados->>'nome', c.nome)
        OR c.situacao IS DISTINCT FROM COALESCE(e.dados->>'situacao', c.situacao)
        OR c.salario IS DISTINCT FROM COALESCE((e.dados->>'salario')::double precision, c.salario)
        OR c.admissao IS DISTINCT FROM COALESCE(e.dados->>'admissao', c.admissao)
        OR c.cod_servico IS DISTINCT FROM COALESCE(CASE WHEN e.dados->>'cod_servico' ~ '^[0-9]+$' THEN (e.dados->>'cod_servico')::int END, c.cod_servico)
        OR c.descricao_servico IS DISTINCT FROM COALESCE(e.dados->>'descricao_servico', c.descricao_servico)
        OR (e.dados ? 'data_demissao' AND c.data_demissao IS DISTINCT FROM e.dados->>'data_demissao')
      )
      RETURNING c.matricula
    `;
    return { criados: inseridos.length, atualizados: atualizados.length, semAlteracao: cadastros.length - inseridos.length - atualizados.length, tomadoresTrocados };
  });
}

/**
 * Troca o Tomador (Cód Serviço) do colaborador — é ele que define o regime (FPAS 515 = Terceiro, 655 =
 * Temporário), taxa adm e gross-up da fatura. Usado pelo seletor de regime no Faturamento (ver
 * RegimeColaborador.tsx), em vez de digitar o número no cadastro. Grava na coluna e no JSON `dados`
 * (que a base de Colaboradores também lê) pra os dois ficarem iguais; cadastro pendente passa a
 * "Trabalhando" porque agora tem Tomador, igual ao vínculo automático do upload.
 */
export async function updateTomadorDoColaborador(matricula: number, tomador: { codigo: number; nome: string }): Promise<Colaborador> {
  await ensureSchema();
  const atual = await getColaborador(matricula);
  if (!atual) throw new Error(`Colaborador ${matricula} não encontrado.`);
  const situacao = atual.situacao === SITUACAO_CADASTRO_PENDENTE ? SITUACAO_TRABALHANDO : atual.situacao;
  const dados = { ...atual.dados, cod_servico: tomador.codigo, descricao_servico: tomador.nome, situacao };
  await getDb()`
    UPDATE colaboradores
    SET cod_servico = ${tomador.codigo}, descricao_servico = ${tomador.nome}, situacao = ${situacao}, dados = ${JSON.stringify(dados)}
    WHERE matricula = ${matricula}
  `;
  return (await getColaborador(matricula))!;
}

/**
 * Troca o Tomador (Cód Serviço) de VÁRIOS colaboradores de uma vez — usado pelo seletor "Tomador do centro
 * de custo" no Faturamento (ver TomadorCentroCusto.tsx), pra unificar a taxa adm/regime de um centro de
 * custo inteiro sem editar um por um. Recebe as matrículas exatas (e não o nome do centro de custo): um
 * centro de custo genérico como "GERAL" é reaproveitado por várias empresas e nunca deve ser trocado em
 * bloco por nome. Atualiza a coluna e o JSON `dados` (que a base de Colaboradores também lê); cadastro
 * pendente que ganha Tomador vira "Trabalhando", igual ao vínculo automático do upload. Retorna quantos mudaram.
 */
export async function updateTomadorEmLote(matriculas: number[], tomador: { codigo: number; nome: string }): Promise<number> {
  const unicas = [...new Set(matriculas)].filter((m) => Number.isInteger(m));
  if (unicas.length === 0) return 0;
  await ensureSchema();
  const sql = getDb();
  const linhas = await sql<{ matricula: number }[]>`
    UPDATE colaboradores
    SET cod_servico = ${tomador.codigo},
        descricao_servico = ${tomador.nome},
        situacao = CASE WHEN situacao = ${SITUACAO_CADASTRO_PENDENTE} THEN ${SITUACAO_TRABALHANDO} ELSE situacao END,
        dados = (
          dados::jsonb
          || jsonb_build_object('cod_servico', ${tomador.codigo}::int, 'descricao_servico', ${tomador.nome}::text)
          || CASE WHEN situacao = ${SITUACAO_CADASTRO_PENDENTE} THEN jsonb_build_object('situacao', ${SITUACAO_TRABALHANDO}::text) ELSE '{}'::jsonb END
        )::text
    WHERE matricula IN ${sql(unicas)}
    RETURNING matricula
  `;
  return linhas.length;
}

/**
 * Junta vários centros de custo num só: todo colaborador cujo código de centro de custo (dados.cod_ccusto) está em `codigosOrigem`
 * passa a ter o código e o nome de `destino`. É o jeito de unificar centros que nasceram separados por nome digitado no upload
 * (ex.: "CHAMA LOGISTICO - FOLHA 1026" e "CHAMA LOGISTICO - ADIANTAMENTO 102026" -> "CHAMA LOGISTICO"). Vale pra qualquer competência —
 * o centro de custo mora no cadastro do colaborador. Não mexe no Tomador. Retorna quantos colaboradores mudaram.
 *
 * Os percentuais digitados por centro de custo (o "% a deduzir do Total fatura" da Prévia e o percentual do ISS) vão junto: em cada
 * competência, o centro final herda o valor dos centros de origem quando ainda não tem o seu e todos os que tinham digitaram o MESMO valor
 * (valores diferentes são ambíguos e ficam pra pessoa digitar). A base das retenções é em reais do centro inteiro e não é somada nem copiada.
 */
export async function unificarCentrosDeCusto(codigosOrigem: string[], destino: { codigo: string; nome: string }): Promise<number> {
  const origens = [...new Set(codigosOrigem.map((c) => c.trim()).filter((c) => c !== ""))];
  if (origens.length === 0) return 0;
  await ensureSchema();
  return getDb().begin(async (sql) => {
    await sql`
      INSERT INTO faturamento_campos (competencia, campo, chave, valor, atualizado_por, atualizado_em)
      SELECT competencia, campo, ${destino.codigo}::text, MIN(valor), 'unificar-centros-de-custo', now()
      FROM faturamento_campos
      WHERE campo IN ('percentualFatura', 'iss') AND chave = ANY(${origens}::text[])
      GROUP BY competencia, campo
      HAVING COUNT(DISTINCT valor) = 1
      ON CONFLICT (competencia, campo, chave) DO NOTHING
    `;
    const linhas = await sql<{ matricula: number }[]>`
      UPDATE colaboradores
      SET dados = (dados::jsonb || jsonb_build_object('cod_ccusto', ${destino.codigo}::text, 'descricao_ccusto', ${destino.nome}::text))::text
      WHERE dados::jsonb ->> 'cod_ccusto' = ANY(${origens}::text[])
      RETURNING matricula
    `;
    return linhas.length;
  });
}

export interface VinculoParaAtualizar {
  matricula: number;
  admissao: string | null;
  dataDemissao: string | null;
  motivoDemissao: string | null;
}

/**
 * Atualiza, em lote, só a ADMISSÃO e a RESCISÃO (data + motivo) dos colaboradores já cadastrados — vinda da planilha
 * mensal "Empregados em Excel" (ver /api/colaboradores/vinculos). Não mexe em Tomador, Centro de Custo, situação,
 * salário nem nos demais dados do cadastro, que seguem sendo mantidos pelo sistema. A admissão da planilha vazia
 * nunca apaga a que já existe; a data/motivo de demissão seguem a planilha (vazio = sem demissão). Grava na coluna e
 * no JSON `dados`, e só toca nas linhas que realmente mudaram. Matrícula que não existe no sistema é só contada.
 */
export async function atualizarVinculosEmLote(
  vinculos: VinculoParaAtualizar[],
): Promise<{ atualizados: number; semAlteracao: number; naoCadastrados: number }> {
  if (vinculos.length === 0) return { atualizados: 0, semAlteracao: 0, naoCadastrados: 0 };
  await ensureSchema();
  const sql = getDb();

  const matriculas = vinculos.map((v) => v.matricula);
  const existentes = await sql<{ matricula: number }[]>`SELECT matricula FROM colaboradores WHERE matricula = ANY(${matriculas}::int[])`;
  const cadastradas = new Set(existentes.map((e) => e.matricula));
  const doSistema = vinculos.filter((v) => cadastradas.has(v.matricula));

  const alteradas = await sql<{ matricula: number }[]>`
    UPDATE colaboradores c
    SET admissao = COALESCE(v.admissao, c.admissao),
        data_demissao = v.data_demissao,
        dados = (
          c.dados::jsonb || jsonb_build_object(
            'admissao', COALESCE(v.admissao, c.admissao),
            'data_demissao', v.data_demissao,
            'motivo_demissao', v.motivo_demissao
          )
        )::text
    FROM unnest(
      ${doSistema.map((v) => v.matricula)}::int[],
      ${doSistema.map((v) => v.admissao)}::text[],
      ${doSistema.map((v) => v.dataDemissao)}::text[],
      ${doSistema.map((v) => v.motivoDemissao)}::text[]
    ) AS v(matricula, admissao, data_demissao, motivo_demissao)
    WHERE c.matricula = v.matricula
      AND (
        c.admissao IS DISTINCT FROM COALESCE(v.admissao, c.admissao)
        OR c.data_demissao IS DISTINCT FROM v.data_demissao
        OR (c.dados::jsonb ->> 'motivo_demissao') IS DISTINCT FROM v.motivo_demissao
      )
    RETURNING c.matricula
  `;

  return { atualizados: alteradas.length, semAlteracao: doSistema.length - alteradas.length, naoCadastrados: vinculos.length - doSistema.length };
}

/** Define os saldos de férias e de 1/3 do colaborador (edição manual, mantidos separados — ver saldo_ferias/saldo_um_terco em db.ts). */
export async function updateSaldosFerias(matricula: number, saldoFerias: number, saldoUmTerco: number): Promise<Colaborador> {
  await ensureSchema();
  await getDb()`
    UPDATE colaboradores SET saldo_ferias = ${saldoFerias}, saldo_um_terco = ${saldoUmTerco} WHERE matricula = ${matricula}
  `;
  const colaborador = await getColaborador(matricula);
  if (!colaborador) throw new Error(`Colaborador ${matricula} não encontrado.`);
  return colaborador;
}

/** Define o CC do colaborador (edição manual na tela de Faturamento — ver cc em db.ts). null/vazio limpa o campo. */
export async function updateCc(matricula: number, cc: string | null): Promise<Colaborador> {
  await ensureSchema();
  await getDb()`UPDATE colaboradores SET cc = ${cc} WHERE matricula = ${matricula}`;
  const colaborador = await getColaborador(matricula);
  if (!colaborador) throw new Error(`Colaborador ${matricula} não encontrado.`);
  return colaborador;
}

/** Saldo (férias OU 1/3, conforme `tipo`) atual de cada matrícula — usado pelo abatimento no upload de Movimentos. */
export async function getSaldos(tipo: TipoSaldoFerias, matriculas: number[]): Promise<Map<number, number>> {
  const map = new Map<number, number>();
  const unicos = [...new Set(matriculas)];
  if (unicos.length === 0) return map;

  await ensureSchema();
  const sql = getDb();
  const coluna = COLUNA_SALDO[tipo];
  const rows =
    coluna === "saldo_ferias"
      ? await sql<{ matricula: number; saldo: number }[]>`SELECT matricula, saldo_ferias as saldo FROM colaboradores WHERE matricula IN ${sql(unicos)}`
      : await sql<{ matricula: number; saldo: number }[]>`SELECT matricula, saldo_um_terco as saldo FROM colaboradores WHERE matricula IN ${sql(unicos)}`;
  for (const row of rows) map.set(row.matricula, row.saldo);
  return map;
}

/** Soma `delta` (pode ser negativo) ao saldo (férias OU 1/3, conforme `tipo`) de cada matrícula em `deltas` — usado pra aplicar/reverter abatimentos. */
export async function ajustarSaldos(tipo: TipoSaldoFerias, deltas: Map<number, number>): Promise<void> {
  if (deltas.size === 0) return;
  await ensureSchema();
  const sql = getDb();
  const coluna = COLUNA_SALDO[tipo];
  for (const [matricula, delta] of deltas) {
    if (delta === 0) continue;
    if (coluna === "saldo_ferias") {
      await sql`UPDATE colaboradores SET saldo_ferias = saldo_ferias + ${delta} WHERE matricula = ${matricula}`;
    } else {
      await sql`UPDATE colaboradores SET saldo_um_terco = saldo_um_terco + ${delta} WHERE matricula = ${matricula}`;
    }
  }
}

/** Situação usada para marcar colaboradores criados automaticamente a partir de um upload de Movimentos, quando a matrícula não é encontrada no cadastro. */
export const SITUACAO_CADASTRO_PENDENTE = "Cadastro pendente";

/** Situação de colaborador ativo, vinda normalmente da planilha de referência (Colaboradores) — usada em engine.ts para liberar PLR/provisões/informativas fixas. Um colaborador "Cadastro pendente" que ganha Cód Serviço automaticamente (ver /api/movimentos) também vira isso, pra não ficar travado sem essas cobranças pra sempre. */
export const SITUACAO_TRABALHANDO = "Trabalhando";
export const SITUACAO_DEMITIDO = "Demitido";

/**
 * Quem tem um lançamento com a palavra "rescisão" no nome do evento (ex.: "LIQUIDO RESCISAO", "1/3 FERIAS PROPORCIONAIS RESCISAO") nos Movimentos
 * foi demitido: a situação do cadastro vira "Demitido" (coluna e JSON `dados`). Não mexe na data de demissão (a planilha Empregados em Excel é quem a traz).
 * `matriculas` limita a quem veio no arquivo enviado; sem ele, olha todos os movimentos já gravados. Retorna quem mudou.
 */
export async function marcarDemitidosPelosMovimentos(matriculas?: number[]): Promise<{ matricula: number; nome: string }[]> {
  if (matriculas && matriculas.length === 0) return [];
  await ensureSchema();
  const sql = getDb();
  return sql<{ matricula: number; nome: string }[]>`
    UPDATE colaboradores c
    SET situacao = ${SITUACAO_DEMITIDO},
        dados = (c.dados::jsonb || jsonb_build_object('situacao', ${SITUACAO_DEMITIDO}::text))::text
    WHERE c.situacao IS DISTINCT FROM ${SITUACAO_DEMITIDO}
      ${matriculas ? sql`AND c.matricula = ANY(${matriculas}::int[])` : sql``}
      AND EXISTS (SELECT 1 FROM movimentos m WHERE m.matricula = c.matricula AND m.evento ILIKE '%RESCIS%')
    RETURNING c.matricula, c.nome
  `;
}

/**
 * Cria um cadastro mínimo (matrícula + nome, sem Tomador) para cada matrícula de
 * `entradas` que ainda não existe em Colaboradores — em vez de só descartar o
 * lançamento com aviso, o colaborador passa a existir e fica fácil de achar
 * (filtro de Situação = "Cadastro pendente") para completar o Cód Serviço. Sem
 * Tomador ainda não entra no faturamento — ver calculateLine em engine.ts.
 */
export async function upsertColaboradoresPendentes(entradas: { matricula: number; nome: string }[]): Promise<Colaborador[]> {
  const matriculas = [...new Set(entradas.map((e) => e.matricula))];
  const existentes = await getColaboradoresPorMatriculas(matriculas);

  const criados: Colaborador[] = [];
  const jaCriados = new Set<number>();
  for (const e of entradas) {
    if (existentes.has(e.matricula) || jaCriados.has(e.matricula)) continue;
    jaCriados.add(e.matricula);
    const colaborador = await upsertColaborador({
      matricula: e.matricula,
      dados: { cod_epr: String(e.matricula), nome: e.nome, situacao: SITUACAO_CADASTRO_PENDENTE },
    });
    criados.push(colaborador);
  }
  return criados;
}

export async function deleteColaborador(matricula: number): Promise<void> {
  await ensureSchema();
  await getDb()`DELETE FROM colaboradores WHERE matricula = ${matricula}`;
}

export interface TomadorPorCcusto {
  codigo: number;
  /** true = esse Centro de Custo já é usado por mais de um Tomador entre os colaboradores cadastrados (ex.: mesmo site atendido por contratos TEMP e CLT diferentes) — não escolhe sozinho. */
  ambiguo: boolean;
}

/**
 * Pra cada Centro de Custo (descrição) em `descricoesCcusto`, descobre qual Cód Serviço
 * (Tomador) os colaboradores JÁ CADASTRADOS nesse mesmo Centro de Custo usam — usado pra
 * vincular automaticamente um colaborador novo ao Tomador certo (ver /api/movimentos): um
 * Centro de Custo específico de um cliente (ex. "ITAU R&S 1050") é um sinal bem mais confiável
 * do que o cabeçalho "Empresa:" de um arquivo de Movimentos, que pode ser só a prestadora que
 * administra a folha (ex. uma agência de RH terceirizando pra vários clientes), não quem paga
 * a fatura. Um Centro de Custo genérico reaproveitado por várias empresas (ex.: "GERAL") fica
 * marcado como ambíguo — nunca escolhe entre Tomadores concorrentes.
 */
export async function getTomadoresPorCcusto(descricoesCcusto: string[]): Promise<Map<string, TomadorPorCcusto>> {
  const resultado = new Map<string, TomadorPorCcusto>();
  const unicos = [...new Set(descricoesCcusto)].filter((d) => d.trim() !== "");
  if (unicos.length === 0) return resultado;

  await ensureSchema();
  const sql = getDb();
  const rows = await sql<{ descricao_ccusto: string; cod_servico: number }[]>`
    SELECT DISTINCT dados::jsonb ->> 'descricao_ccusto' as descricao_ccusto, cod_servico
    FROM colaboradores
    WHERE dados::jsonb ->> 'descricao_ccusto' = ANY(${unicos}) AND cod_servico IS NOT NULL
  `;

  const codigosPorCcusto = new Map<string, Set<number>>();
  for (const row of rows) {
    const set = codigosPorCcusto.get(row.descricao_ccusto) ?? new Set<number>();
    set.add(row.cod_servico);
    codigosPorCcusto.set(row.descricao_ccusto, set);
  }
  for (const [ccusto, codigos] of codigosPorCcusto) {
    const [primeiro] = codigos;
    resultado.set(ccusto, codigos.size === 1 ? { codigo: primeiro, ambiguo: false } : { codigo: primeiro, ambiguo: true });
  }
  return resultado;
}

/** Pares (código, descrição) de Centro de Custo já cadastrados em algum colaborador — base pra inferir o Ccusto pelo nome do arquivo (ver ccustoDoNomeArquivo.ts). */
export async function listCcustosCadastrados(): Promise<{ codigo: string; nome: string }[]> {
  await ensureSchema();
  const rows = await getDb()<{ codigo: string; nome: string }[]>`
    SELECT DISTINCT dados::jsonb ->> 'cod_ccusto' AS codigo, dados::jsonb ->> 'descricao_ccusto' AS nome
    FROM colaboradores
    WHERE COALESCE(dados::jsonb ->> 'cod_ccusto', '') != '' AND COALESCE(dados::jsonb ->> 'descricao_ccusto', '') != ''
  `;
  return rows;
}

export async function countColaboradores(): Promise<number> {
  await ensureSchema();
  const [{ n }] = await getDb()<{ n: number }[]>`SELECT COUNT(*)::int as n FROM colaboradores`;
  return n;
}

export async function listSituacoes(): Promise<string[]> {
  await ensureSchema();
  const rows = await getDb()<{ situacao: string }[]>`
    SELECT DISTINCT situacao FROM colaboradores WHERE situacao IS NOT NULL ORDER BY situacao
  `;
  return rows.map((r) => r.situacao);
}

/** Valores distintos e não vazios de um campo de `dados` (JSON) — usado para popular os dropdowns de filtro. */
export async function listValoresDistintosDados(campo: string): Promise<string[]> {
  await ensureSchema();
  const rows = await getDb()<{ v: string }[]>`
    SELECT DISTINCT dados::jsonb ->> ${campo} as v FROM colaboradores
    WHERE dados::jsonb ->> ${campo} IS NOT NULL AND dados::jsonb ->> ${campo} != ''
    ORDER BY v
  `;
  return rows.map((r) => r.v);
}

