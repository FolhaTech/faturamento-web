import { ensureSchema, getDb } from "../db";
import type { DadosColaborador } from "../types";
import type { ColaboradorInput } from "./colaboradores";

/** "MM/AAAA" -> ano × 100 + mês (202611), pra ordenar e comparar meses; null se o texto não é um mês válido. */
export function ordemDoMes(mes: string): number | null {
  const m = /^(\d{2})\/(\d{4})$/.exec(mes.trim());
  if (!m) return null;
  const mesNum = Number(m[1]);
  return mesNum >= 1 && mesNum <= 12 ? Number(m[2]) * 100 + mesNum : null;
}

export interface MesEmpregados {
  mes: string;
  ordem: number;
  total: number;
  enviadoEm: string;
}

/**
 * Guarda a planilha "Empregados em Excel" de um mês INTEIRA (um registro por matrícula, com todos os campos da planilha): cada mês fica salvo
 * separado e nunca é apagado por outro mês. Reenviar o MESMO mês substitui só aquele mês.
 */
export async function salvarEmpregadosDoMes(mes: string, cadastros: ColaboradorInput[]): Promise<void> {
  const ordem = ordemDoMes(mes);
  if (ordem === null) throw new Error(`Mês inválido: ${mes}`);
  await ensureSchema();
  await getDb().begin(async (sql) => {
    await sql`DELETE FROM empregados_mensal WHERE mes = ${mes}`;
    if (cadastros.length === 0) return;
    const entrada = JSON.stringify(cadastros);
    await sql`
      INSERT INTO empregados_mensal (mes, ordem, matricula, dados)
      SELECT ${mes}, ${ordem}::int, matricula, dados::text
      FROM jsonb_to_recordset(${entrada}::text::jsonb) AS e(matricula integer, dados jsonb)
    `;
  });
}

/** Meses de Empregados em Excel guardados, do mais recente pro mais antigo. */
export async function listMesesEmpregados(): Promise<MesEmpregados[]> {
  await ensureSchema();
  const rows = await getDb()<{ mes: string; ordem: number; total: number; enviado_em: Date }[]>`
    SELECT mes, MAX(ordem)::int AS ordem, COUNT(*)::int AS total, MAX(enviado_em) AS enviado_em
    FROM empregados_mensal GROUP BY mes ORDER BY MAX(ordem) DESC
  `;
  return rows.map((r) => ({ mes: r.mes, ordem: r.ordem, total: r.total, enviadoEm: new Date(r.enviado_em).toISOString() }));
}

/** Ordem (AAAAMM) do mês mais recente guardado, ou null se não há nenhum. */
export async function ordemMaisRecenteEmpregados(): Promise<number | null> {
  await ensureSchema();
  const [r] = await getDb()<{ ordem: number | null }[]>`SELECT MAX(ordem)::int AS ordem FROM empregados_mensal`;
  return r?.ordem ?? null;
}

/**
 * Pra cada matrícula, os dados da planilha do mês `ordemAte` ou, se aquele mês não tem a matrícula, do mês guardado mais recente ANTES dele.
 * Matrícula sem nenhum mês guardado até lá fica de fora (vale o cadastro atual).
 */
export async function getEmpregadosAteMes(matriculas: number[], ordemAte: number): Promise<Map<number, DadosColaborador>> {
  const resultado = new Map<number, DadosColaborador>();
  const unicos = [...new Set(matriculas)];
  if (unicos.length === 0) return resultado;
  await ensureSchema();
  const rows = await getDb()<{ matricula: number; dados: string }[]>`
    SELECT DISTINCT ON (matricula) matricula, dados
    FROM empregados_mensal
    WHERE matricula = ANY(${unicos}::int[]) AND ordem <= ${ordemAte}
    ORDER BY matricula, ordem DESC
  `;
  for (const r of rows) resultado.set(r.matricula, JSON.parse(r.dados) as DadosColaborador);
  return resultado;
}
