import { normalizaTexto } from "../text";
import type { RubricaSomada } from "./aggregate";
import type { CalculatedLine } from "./engine";

/** Campo do cadastro do colaborador (dados.valor_rescisao) onde fica guardado o valor da rescisão — ver salvarValoresRescisao em repo/colaboradores.ts. */
export const CAMPO_VALOR_RESCISAO = "valor_rescisao";

/** Evento de verba rescisória cobrada: férias proporcionais, 1/3, 13º de rescisão, saldo de salário e aviso prévio. */
export function ehEventoDeRescisao(evento: string): boolean {
  return /RESCIS|FERIAS PROPORC|SALDO DE SALARIO|AVISO PREVIO/.test(normalizaTexto(evento));
}

/**
 * Valor da rescisão de cada colaborador numa competência: soma da Despesa (valor + encargos, `base`) das linhas cobradas de rescisão.
 * Descontos e eventos fora da fatura (líquido de rescisão, FGTS/INSS de rescisão, aviso prévio reavido…) não entram. Só devolve quem tem valor.
 */
export function valoresRescisaoPorMatricula(lines: CalculatedLine[]): Map<number, number> {
  const resultado = new Map<number, number>();
  for (const l of lines) {
    if (l.trilha === "excluido" || !ehEventoDeRescisao(l.evento)) continue;
    resultado.set(l.matricula, (resultado.get(l.matricula) ?? 0) + l.base);
  }
  for (const [matricula, valor] of resultado) {
    const arredondado = Math.round(valor * 100) / 100;
    if (arredondado > 0) resultado.set(matricula, arredondado);
    else resultado.delete(matricula);
  }
  return resultado;
}

/**
 * Valor da rescisão de UM colaborador que o "Descontar a rescisão na Prévia" tira do valor a cobrar: o "Subtotal desconto" da Rescisão dele (Desc. Férias +
 * Desc. 13º, ver somaDescontosRescisaoPorMatriculas), passado em `cadastro`. Só sem esse valor cai pra soma da Despesa das rubricas de rescisão cobradas na
 * fatura mostrada (mesmo critério de valoresRescisaoPorMatricula).
 */
export function rescisaoDoColaborador(colaborador: { rubricas: RubricaSomada[] }, cadastro: number | null = null): number {
  if (cadastro !== null && cadastro > 0) return Math.round(cadastro * 100) / 100;
  let total = 0;
  for (const r of colaborador.rubricas) if (r.trilha !== "excluido" && ehEventoDeRescisao(r.evento)) total += r.despesa;
  const arredondado = Math.round(total * 100) / 100;
  return arredondado > 0 ? arredondado : 0;
}

/** Código reservado e nome do evento sintético "Descontar a rescisão na Prévia" (ver generateDescontoRescisaoPreviaCharges em engine.ts). */
export const CODIGO_DESCONTO_RESCISAO_PREVIA = 900010;
export const EVENTO_DESCONTO_RESCISAO_PREVIA = "DESCONTO RESCISÃO NA PRÉVIA";
