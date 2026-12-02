/**
 * Centro de custo escolhido no seletor de FaturamentoViewer. Quem escolhe (viewer) e quem precisa saber na hora de salvar
 * (SalvarFaturaBanner, que fica fora do viewer) são componentes irmãos — este módulo é o ponto de encontro entre os dois.
 */
export interface CcustoSelecionado {
  codigo: string;
  nome: string;
}

let atual: CcustoSelecionado | null = null;
const ouvintes = new Set<() => void>();

export function definirCcustoSelecionado(valor: CcustoSelecionado | null): void {
  if (atual?.codigo === valor?.codigo && atual?.nome === valor?.nome) return;
  atual = valor;
  ouvintes.forEach((o) => o());
}

export function lerCcustoSelecionado(): CcustoSelecionado | null {
  return atual;
}

export function observarCcustoSelecionado(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  return () => ouvintes.delete(ouvinte);
}
