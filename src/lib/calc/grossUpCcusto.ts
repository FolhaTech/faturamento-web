import { lerGrossUpDoCampo } from "../grossUpCampo";
import type { CalculatedLine } from "./engine";
import { calcularNf } from "./engine";

/**
 * Gross Up por centro de custo: o centro de custo que tem um Gross Up próprio na competência recalcula a Nota Fiscal das linhas dele com ele — os outros
 * centros do mesmo Tomador continuam com o Gross Up do Tomador. Só mexe nas linhas que seguiam o Gross Up do Tomador (as que nasceram sem gross-up,
 * como o crédito da reserva da Folha, ficam como estão).
 */
export function aplicarGrossUpPorCcusto(lines: CalculatedLine[], grossUpPorCcusto: Record<string, string>): CalculatedLine[] {
  if (Object.keys(grossUpPorCcusto).length === 0) return lines;
  return lines.map((l) => {
    const proprio = lerGrossUpDoCampo(grossUpPorCcusto[l.ccustoCodigo]);
    if (!proprio) return l;
    const seguiaOTomador = Math.abs(l.nf - calcularNf(l.fatura, l.tomadorGrossUp, l.tomadorGrossUpOperacao)) < 0.005;
    if (!seguiaOTomador) return l;
    const nf = calcularNf(l.fatura, proprio.grossUp, proprio.operacao);
    return { ...l, tomadorGrossUp: proprio.grossUp, tomadorGrossUpOperacao: proprio.operacao, nf, impostos: nf - l.fatura };
  });
}
