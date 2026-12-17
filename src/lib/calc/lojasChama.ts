import { normalizaTexto } from "../text";

/**
 * Lojas do Grupo Chama que faturam como centro de custo próprio (cada uma com seu CNPJ). O centro de custo vem do upload de movimentos
 * (ex.: "CHAMA TATUAPE - ADIANTAMENTO 12/26"), então a loja é reconhecida pelo nome (sem acento/caixa) contido na descrição.
 */
export const LOJAS_CHAMA: { loja: number; nome: string; chave: string; cnpj: string }[] = [
  { loja: 14, nome: "Tatuapé", chave: "TATUAPE", cnpj: "03.205.493/0003-56" },
  { loja: 15, nome: "Mooca", chave: "MOOCA", cnpj: "03.205.493/0004-37" },
  { loja: 16, nome: "Água Rasa", chave: "AGUA RASA", cnpj: "03.205.493/0005-18" },
];

/** Loja do Grupo Chama a que o centro de custo pertence (pelo nome), ou null se não for uma das lojas cadastradas. */
export function lojaChamaDoCcusto(ccustoNome: string): (typeof LOJAS_CHAMA)[number] | null {
  const n = normalizaTexto(ccustoNome).replace(/\s+/g, " ");
  return LOJAS_CHAMA.find((l) => n.includes(l.chave)) ?? null;
}

/** " · CNPJ 03.205.493/0003-56 (Loja 14 – Tatuapé)" pro cabeçalho de telas/relatórios; vazio se o centro de custo não é uma loja cadastrada. */
export function trechoCnpjDoCcusto(ccustoNome: string): string {
  const l = lojaChamaDoCcusto(ccustoNome);
  return l ? ` · CNPJ ${l.cnpj} (Loja ${l.loja} – ${l.nome})` : "";
}
