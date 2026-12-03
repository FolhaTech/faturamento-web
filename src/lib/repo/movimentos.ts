import { randomUUID } from "node:crypto";
import { ORIGEM_FERIAS_AUTOMATICAS } from "../calc/reservasFaturadas";
import { ensureSchema, getDb } from "../db";
import type { Movimento, TipoSaldoFerias } from "../types";

interface Row {
  id: string;
  codigo: number;
  matricula: number;
  nome: string;
  evento: string;
  competencia: string;
  valor: number;
  ref: number;
  tipo: string;
  forma: string | null;
  abatimento_ferias: number;
  abatimento_saldo_tipo: string | null;
  cod_ccusto: string | null;
  descricao_ccusto: string | null;
}

function toMovimento(row: Row): Movimento {
  return {
    id: row.id,
    codigo: row.codigo,
    matricula: row.matricula,
    nome: row.nome,
    evento: row.evento,
    competencia: row.competencia,
    valor: row.valor,
    ref: row.ref,
    tipo: row.tipo as Movimento["tipo"],
    forma: row.forma,
    abatimentoFerias: row.abatimento_ferias,
    abatimentoSaldoTipo: row.abatimento_saldo_tipo as TipoSaldoFerias | null,
    codCcusto: row.cod_ccusto,
    descricaoCcusto: row.descricao_ccusto,
  };
}

export async function listMovimentosByCompetencia(competencia: string): Promise<Movimento[]> {
  await ensureSchema();
  const rows = await getDb()<Row[]>`SELECT * FROM movimentos WHERE competencia = ${competencia}`;
  return rows.map(toMovimento);
}

export async function listCompetencias(): Promise<string[]> {
  await ensureSchema();
  const rows = await getDb()<{ competencia: string }[]>`
    SELECT DISTINCT competencia FROM movimentos ORDER BY competencia DESC
  `;
  return rows.map((r) => r.competencia);
}

export async function countMovimentos(): Promise<number> {
  await ensureSchema();
  const [{ n }] = await getDb()<{ n: number }[]>`SELECT COUNT(*)::int as n FROM movimentos`;
  return n;
}

/** Quantos lançamentos já existem hoje para cada competência — usado na tela de Movimentos (visão geral, todo mundo). */
export async function countMovimentosPorCompetencia(competencias: string[]): Promise<Map<string, number>> {
  await ensureSchema();
  if (competencias.length === 0) return new Map();
  const rows = await getDb()<{ competencia: string; n: number }[]>`
    SELECT competencia, COUNT(*)::int as n FROM movimentos WHERE competencia = ANY(${competencias}) GROUP BY competencia
  `;
  return new Map(rows.map((r) => [r.competencia, r.n]));
}

/**
 * Quantos lançamentos já existem hoje pra cada competência, mas contando só as matrículas dadas
 * — usado pra avisar antes de um upload substituir (ver replaceMovimentosPorCompetencia, que só
 * mexe nos lançamentos das matrículas do arquivo novo, não na competência inteira). Um arquivo
 * de um cliente que ainda não tinha nada importado nessa competência dá 0 aqui, mesmo que a
 * competência já tenha lançamentos de OUTROS clientes.
 */
export async function countMovimentosPorCompetenciaEMatriculas(pares: { competencia: string; matriculas: number[] }[]): Promise<Map<string, number>> {
  await ensureSchema();
  const sql = getDb();
  const resultado = new Map<string, number>();
  for (const { competencia, matriculas } of pares) {
    if (matriculas.length === 0) {
      resultado.set(competencia, 0);
      continue;
    }
    const [{ n }] = await sql<{ n: number }[]>`
      SELECT COUNT(*)::int as n FROM movimentos WHERE competencia = ${competencia} AND matricula = ANY(${matriculas})
    `;
    resultado.set(competencia, n);
  }
  return resultado;
}

export interface MovimentoInput {
  codigo: number;
  matricula: number;
  nome: string;
  evento: string;
  competencia: string;
  valor: number;
  ref: number;
  tipo: Movimento["tipo"];
  forma: string | null;
  /** Ver Movimento.abatimentoFerias. Ausente = 0 (linha comum, sem abatimento). */
  abatimentoFerias?: number;
  /** Ver Movimento.abatimentoSaldoTipo. Ausente/null = nenhum abatimento. */
  abatimentoSaldoTipo?: TipoSaldoFerias | null;
  /** Ver Movimento.codCcusto — centro de custo do colaborador no momento do upload. */
  codCcusto?: string | null;
  descricaoCcusto?: string | null;
}

/**
 * Soma de `abatimento_ferias` já aplicado, por matrícula e por tipo de saldo (férias/1/3),
 * nos lançamentos das competências dadas — chame ANTES de replaceMovimentosPorCompetencia
 * (que apaga essas linhas) para poder devolver esse valor ao saldo certo antes de recalcular
 * o abatimento do novo arquivo (ver abatimentoFerias.ts).
 */
export async function sumAbatimentoPorMatriculaETipo(
  competencias: string[],
): Promise<Record<TipoSaldoFerias, Map<number, number>>> {
  const resultado: Record<TipoSaldoFerias, Map<number, number>> = { ferias: new Map(), terco: new Map() };
  if (competencias.length === 0) return resultado;

  await ensureSchema();
  const sql = getDb();
  const rows = await sql<{ matricula: number; abatimento_saldo_tipo: string; total: number }[]>`
    SELECT matricula, abatimento_saldo_tipo, SUM(abatimento_ferias)::float as total FROM movimentos
    WHERE competencia IN ${sql(competencias)} AND abatimento_ferias != 0 AND abatimento_saldo_tipo IS NOT NULL
    GROUP BY matricula, abatimento_saldo_tipo
  `;
  for (const row of rows) {
    if (row.abatimento_saldo_tipo === "ferias" || row.abatimento_saldo_tipo === "terco") {
      resultado[row.abatimento_saldo_tipo].set(row.matricula, row.total);
    }
  }
  return resultado;
}

/**
 * Substitui os lançamentos das matrículas presentes em `linhas`, dentro de cada competência —
 * reenviar o arquivo de um colaborador/cliente atualiza os lançamentos DELE em vez de duplicar.
 *
 * NÃO apaga a competência inteira: os arquivos de origem costumam vir segmentados por cliente
 * (um Centro de Custo por arquivo, ver parseMovimentos.ts) — um cliente diferente pode subir o
 * arquivo dele pra mesma competência depois, e isso não pode apagar o que já tinha sido
 * importado de outro cliente. Só as matrículas que aparecem em `linhas` são substituídas; quem
 * não aparece no arquivo novo fica intacto.
 *
 * Também descarta as faturas salvas ATIVAS (de qualquer usuário, ver faturasSalvas.ts) das
 * competências tocadas, se houver: os dados de origem mudaram, então nenhuma foto congelada
 * reflete mais o estado atual — cada usuário que tinha uma volta a ver o cálculo ao vivo,
 * pendente de salvar de novo. Não apaga nada: as entradas ficam na timeline, só marcadas como
 * descartadas.
 */
export async function replaceMovimentosPorCompetencia(linhas: MovimentoInput[]): Promise<number> {
  await ensureSchema();
  const sql = getDb();

  const matriculasPorCompetencia = new Map<string, Set<number>>();
  for (const l of linhas) {
    const set = matriculasPorCompetencia.get(l.competencia) ?? new Set<number>();
    set.add(l.matricula);
    matriculasPorCompetencia.set(l.competencia, set);
  }

  await sql.begin(async (tx) => {
    for (const [comp, matriculas] of matriculasPorCompetencia) {
      await tx`DELETE FROM movimentos WHERE competencia = ${comp} AND matricula = ANY(${[...matriculas]})`;
      await tx`UPDATE faturas_salvas SET descartada = true WHERE competencia = ${comp} AND descartada = false`;
    }
    if (linhas.length > 0) {
      await tx`
        INSERT INTO movimentos ${tx(
          linhas.map((l) => ({
            id: randomUUID(),
            codigo: l.codigo,
            matricula: l.matricula,
            nome: l.nome,
            evento: l.evento,
            competencia: l.competencia,
            valor: l.valor,
            ref: l.ref,
            tipo: l.tipo,
            forma: l.forma,
            abatimento_ferias: l.abatimentoFerias ?? 0,
            abatimento_saldo_tipo: l.abatimentoSaldoTipo ?? null,
            cod_ccusto: l.codCcusto ?? null,
            descricao_ccusto: l.descricaoCcusto ?? null,
          })),
          "id",
          "codigo",
          "matricula",
          "nome",
          "evento",
          "competencia",
          "valor",
          "ref",
          "tipo",
          "forma",
          "abatimento_ferias",
          "abatimento_saldo_tipo",
          "cod_ccusto",
          "descricao_ccusto",
        )}
      `;
    }
  });

  return linhas.length;
}

export interface ResultadoExclusaoCompetencia {
  /** Lançamentos (linhas de Movimentos) apagados. */
  lancamentos: number;
  /** Colaboradores distintos que tinham lançamento. */
  colaboradores: number;
  /** Provisões mensais de férias/13º gravadas por essa Folha, apagadas. */
  provisoes: number;
  /** Faturas salvas ativas da competência, descartadas (ficam na timeline). */
  faturasDescartadas: number;
  /** Créditos automáticos de férias da Folha retirados. */
  creditosRetirados: number;
}

/**
 * Exclui TODOS os lançamentos de uma competência (a Folha — ou a Prévia — inteira, de todos os centros de custo), numa transação só:
 * - devolve ao saldo de férias/13º de cada colaborador o que o upload dessa competência tinha abatido (ver abatimentoFerias.ts) — senão
 *   os saldos ficariam gastos por uma Folha que não existe mais;
 * - apaga as provisões de férias/13º que essa Folha gravou (ver provisoesMensais.ts), pra Rescisão não contar um mês que saiu;
 * - descarta as faturas salvas ativas da competência, como o reenvio do arquivo faz (as entradas ficam na timeline, só marcadas);
 * - retira os créditos AUTOMÁTICOS de férias dela (retirado_por do próprio sincronismo, então enviar a Folha de novo recria o crédito).
 * Não apaga o que foi digitado à mão: descontos lançados, créditos aplicados, % a deduzir, adiantamentos, eventos excluídos — voltam a valer
 * se a Folha for enviada de novo. Sem lançamento na competência não muda nada e devolve lancamentos = 0.
 */
export async function excluirCompetencia(competencia: string): Promise<ResultadoExclusaoCompetencia> {
  await ensureSchema();
  return getDb().begin(async (tx) => {
    const abatidos = await tx<{ matricula: number; tipo: string; total: number }[]>`
      SELECT matricula, abatimento_saldo_tipo AS tipo, SUM(abatimento_ferias)::float AS total FROM movimentos
      WHERE competencia = ${competencia} AND abatimento_ferias != 0 AND abatimento_saldo_tipo IN ('ferias', 'terco')
      GROUP BY matricula, abatimento_saldo_tipo
    `;
    for (const a of abatidos) {
      if (a.tipo === "ferias") await tx`UPDATE colaboradores SET saldo_ferias = saldo_ferias + ${a.total} WHERE matricula = ${a.matricula}`;
      else await tx`UPDATE colaboradores SET saldo_um_terco = saldo_um_terco + ${a.total} WHERE matricula = ${a.matricula}`;
    }
    const apagados = await tx<{ matricula: number }[]>`DELETE FROM movimentos WHERE competencia = ${competencia} RETURNING matricula`;
    const provisoes = await tx`DELETE FROM provisoes_mensais WHERE competencia = ${competencia} RETURNING matricula`;
    const faturas = await tx`UPDATE faturas_salvas SET descartada = true WHERE competencia = ${competencia} AND descartada = false RETURNING id`;
    const creditos = await tx`
      UPDATE reservas_creditos SET retirado_em = now(), retirado_por = ${ORIGEM_FERIAS_AUTOMATICAS}
      WHERE competencia = ${competencia} AND tipo = 'ferias' AND usuario = ${ORIGEM_FERIAS_AUTOMATICAS} AND retirado_em IS NULL
      RETURNING id
    `;
    return {
      lancamentos: apagados.length,
      colaboradores: new Set(apagados.map((a) => a.matricula)).size,
      provisoes: provisoes.length,
      faturasDescartadas: faturas.length,
      creditosRetirados: creditos.length,
    };
  });
}
