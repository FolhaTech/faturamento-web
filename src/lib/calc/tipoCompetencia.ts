/**
 * Tipos de competência. Prévia e Folha são o padrão; os três seguintes são do Grupo Chama:
 * - adiantamento: "Adiantamento Folha" (cobrança antecipada do mês — o que na Chama substitui a Prévia);
 * - previa_folha: "Prévia da Folha" (cálculo no meio do mês);
 * - folha_final: "Folha Final" (fechamento) — desconta o que já foi cobrado no Adiantamento Folha e na Prévia da Folha, e o saldo vai
 *   no Adiantamento Folha do mês seguinte (ver competenciasDePreviaDaFolha e saldoParaOMesSeguinte em faturaCompetencia.ts).
 */
export type TipoCompetencia = "previa" | "folha" | "adiantamento" | "previa_folha" | "folha_final";

/**
 * Sufixo aplicado à competência lida do arquivo (ex.: "09/2026" -> "09/2026 (Prévia)") — cada tipo da mesma competência fica como uma
 * "competência" distinta em Movimentos/faturas_salvas/descontos_saldo, sem precisar de coluna nova em lugar nenhum: reenviar um tipo
 * substitui só ele, e todos convivem e aparecem separados no seletor da tela de Faturamento (ver /api/movimentos). Competências
 * antigas, de antes desse recurso existir, ficam sem sufixo — tratadas como uma competência à parte, sem tipo marcado.
 */
const SUFIXOS: Record<TipoCompetencia, string> = {
  previa: " (Prévia)",
  folha: " (Folha)",
  adiantamento: " (Adiantamento Folha)",
  previa_folha: " (Prévia da Folha)",
  folha_final: " (Folha Final)",
};

/** Nome de cada tipo como aparece na tela. */
export const ROTULO_TIPO: Record<TipoCompetencia, string> = {
  previa: "Prévia",
  folha: "Folha",
  adiantamento: "Adiantamento Folha",
  previa_folha: "Prévia da Folha",
  folha_final: "Folha Final",
};

/** Ordem em que os tipos aparecem dentro de cada mês. */
export const ORDEM_TIPOS: TipoCompetencia[] = ["folha", "folha_final", "previa", "adiantamento", "previa_folha"];

/** "09/2026" -> "09/2026 (Prévia)"/"09/2026 (Folha)"/… — competência vazia (linha com erro de leitura) fica sem sufixo, continua vazia. */
export function aplicarTipoNaCompetencia(competencia: string, tipo: TipoCompetencia): string {
  const base = competencia.trim();
  return base === "" ? competencia : `${base}${SUFIXOS[tipo]}`;
}

/**
 * Troca o sufixo de tipo de uma competência marcada — usado pra achar a Prévia correspondente de
 * uma Folha (e vice-versa) na tela de Faturamento (ver page.tsx). null se `competencia` não
 * terminar com o sufixo de `de` (não é desse tipo, ou é uma competência antiga sem marcação).
 */
export function trocarTipoCompetencia(competencia: string, de: TipoCompetencia, para: TipoCompetencia): string | null {
  if (!competencia.endsWith(SUFIXOS[de])) return null;
  const base = competencia.slice(0, -SUFIXOS[de].length);
  return `${base}${SUFIXOS[para]}`;
}

/** "09/2026 (Prévia)" -> 202609 (ano × 100 + mês), pra ordenar competências no tempo; null se não começar com MM/AAAA. */
export function ordemCompetencia(competencia: string): number | null {
  const m = /^\s*(\d{1,2})\/(\d{4})/.exec(competencia);
  if (!m) return null;
  const mes = Number(m[1]);
  return mes >= 1 && mes <= 12 ? Number(m[2]) * 100 + mes : null;
}

/** "11/2026 (Folha Final)" -> { base: "11/2026", tipo: "folha_final" }; sem sufixo (competência antiga) -> tipo null. */
export function separarTipoCompetencia(competencia: string): { base: string; tipo: TipoCompetencia | null } {
  for (const tipo of Object.keys(SUFIXOS) as TipoCompetencia[]) {
    if (competencia.endsWith(SUFIXOS[tipo])) return { base: competencia.slice(0, -SUFIXOS[tipo].length), tipo };
  }
  return { base: competencia, tipo: null };
}

/** Nome do tipo da competência pra mostrar ("Folha", "Adiantamento Folha"…) — "competência" quando é antiga, sem tipo. */
export function rotuloDoTipo(competencia: string): string {
  const { tipo } = separarTipoCompetencia(competencia);
  return tipo ? ROTULO_TIPO[tipo] : "competência";
}

/**
 * true quando a competência é uma cobrança antecipada, que a Folha (ou a Folha Final) depois desconta: Prévia, Adiantamento Folha ou Prévia
 * da Folha — só nelas o "% a deduzir do Total fatura" aparece na tela, e nelas não vale lançamento de reserva/férias.
 */
export function ehPrevia(competencia: string): boolean {
  const { tipo } = separarTipoCompetencia(competencia);
  return tipo === "previa" || tipo === "adiantamento" || tipo === "previa_folha";
}

/** true quando é a Folha Final do Grupo Chama. */
export function ehFolhaFinal(competencia: string): boolean {
  return separarTipoCompetencia(competencia).tipo === "folha_final";
}

/** true quando é um Adiantamento Folha do Grupo Chama. */
export function ehAdiantamento(competencia: string): boolean {
  return separarTipoCompetencia(competencia).tipo === "adiantamento";
}

/**
 * Competências já cobradas que a Folha dada desconta no complementar: a Prévia, pra "(Folha)"; o Adiantamento Folha e a Prévia da Folha do
 * mesmo mês, pra "(Folha Final)". Vazio pra qualquer outra competência.
 */
export function competenciasDePreviaDaFolha(competencia: string): string[] {
  const previa = trocarTipoCompetencia(competencia, "folha", "previa");
  if (previa) return [previa];
  return [trocarTipoCompetencia(competencia, "folha_final", "adiantamento"), trocarTipoCompetencia(competencia, "folha_final", "previa_folha")].filter(
    (c): c is string => c !== null,
  );
}

/** "11/2026 (Folha Final)" -> "12/2026 (Adiantamento Folha)": o Adiantamento que cobra o saldo da Folha Final. null se não for Folha Final. */
export function adiantamentoDoMesSeguinte(competencia: string): string | null {
  const { base, tipo } = separarTipoCompetencia(competencia);
  const m = /^(\d{2})\/(\d{4})$/.exec(base);
  if (tipo !== "folha_final" || !m) return null;
  const mes = Number(m[1]);
  const proximo = mes === 12 ? `01/${Number(m[2]) + 1}` : `${String(mes + 1).padStart(2, "0")}/${m[2]}`;
  return aplicarTipoNaCompetencia(proximo, "adiantamento");
}

/** "12/2026 (Adiantamento Folha)" -> "11/2026 (Folha Final)": a Folha Final cujo saldo este Adiantamento cobra. null se não for Adiantamento Folha. */
export function folhaFinalDoMesAnterior(competencia: string): string | null {
  const { base, tipo } = separarTipoCompetencia(competencia);
  const m = /^(\d{2})\/(\d{4})$/.exec(base);
  if (tipo !== "adiantamento" || !m) return null;
  const mes = Number(m[1]);
  const anterior = mes === 1 ? `12/${Number(m[2]) - 1}` : `${String(mes - 1).padStart(2, "0")}/${m[2]}`;
  return aplicarTipoNaCompetencia(anterior, "folha_final");
}

/** Percentual do Total fatura que o Adiantamento Folha e a Prévia da Folha (Grupo Chama) deduzem quando ninguém digitou outro. */
export const PERCENTUAL_PADRAO_CHAMA = 50;

/** O "% a deduzir do Total fatura" padrão da competência: `PERCENTUAL_PADRAO_CHAMA` no Adiantamento Folha; null nas demais (a Prévia da Folha desconta o Valor a cobrar do Adiantamento Folha, ver adiantamentoDaPreviaDaFolha). */
export function percentualPadraoDaCompetencia(competencia: string): number | null {
  const { tipo } = separarTipoCompetencia(competencia);
  return tipo === "adiantamento" ? PERCENTUAL_PADRAO_CHAMA : null;
}

/** "11/2026 (Prévia da Folha)" -> "11/2026 (Adiantamento Folha)": o Adiantamento Folha cujo Valor a cobrar a Prévia da Folha desconta do Total fatura. null se não for Prévia da Folha. */
export function adiantamentoDaPreviaDaFolha(competencia: string): string | null {
  return trocarTipoCompetencia(competencia, "previa_folha", "adiantamento");
}
