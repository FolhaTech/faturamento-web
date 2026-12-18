import type { GrossUpOperacao } from "./types";

const OPERACOES: GrossUpOperacao[] = ["+", "-", "*", "/"];

/** Gross Up de UM centro de custo numa competência, como guardado em faturamento_campos (campo grossUp, chave = código do centro de custo): "+13,25", "/86,75"… */
export function lerGrossUpDoCampo(texto: string | undefined): { grossUp: number; operacao: GrossUpOperacao } | null {
  const t = (texto ?? "").trim();
  if (t === "") return null;
  const operacao = t[0] as GrossUpOperacao;
  if (!OPERACOES.includes(operacao)) return null;
  const percentual = Number(t.slice(1).trim().replace(",", "."));
  if (!Number.isFinite(percentual) || percentual < 0 || percentual > 100) return null;
  return { grossUp: percentual / 100, operacao };
}

export function formatarGrossUpDoCampo(percentual: number, operacao: GrossUpOperacao): string {
  return `${operacao}${String(Math.round(percentual * 100) / 100).replace(".", ",")}`;
}
