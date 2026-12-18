import { getEmpregadosAteMes } from "../repo/empregadosMensal";
import type { Colaborador, DadosColaborador } from "../types";
import { ordemCompetencia } from "./tipoCompetencia";

function texto(v: unknown): string | null {
  return v === null || v === undefined || v === "" ? null : String(v);
}

/** Campos que continuam sendo os do sistema (não mudam com o mês): Tomador (regime) e centro de custo — mesma regra do envio da planilha. */
const DO_SISTEMA = ["cod_servico", "descricao_servico", "cod_ccusto", "descricao_ccusto"] as const;

/**
 * Cadastro do colaborador COMO ESTAVA no Empregados em Excel do mês da competência (ou do mês guardado mais recente antes dele): nome, situação,
 * salário, admissão, rescisão e os demais campos da planilha vêm do mês; Tomador, centro de custo, saldos, CC e o que não está na planilha
 * seguem o cadastro atual. Sem planilha guardada pra essa matrícula até o mês, vale o cadastro atual.
 */
export async function aplicarEmpregadosDoMes(colaboradores: Map<number, Colaborador>, competencia: string | null): Promise<Map<number, Colaborador>> {
  const ordem = competencia ? ordemCompetencia(competencia) : null;
  if (ordem === null || colaboradores.size === 0) return colaboradores;
  const doMes = await getEmpregadosAteMes([...colaboradores.keys()], ordem);
  if (doMes.size === 0) return colaboradores;

  const resultado = new Map<number, Colaborador>();
  for (const [matricula, c] of colaboradores) {
    const snap = doMes.get(matricula);
    if (!snap) {
      resultado.set(matricula, c);
      continue;
    }
    const dados: DadosColaborador = { ...c.dados, ...snap };
    for (const k of DO_SISTEMA) {
      if (k in c.dados) dados[k] = c.dados[k];
      else delete dados[k];
    }
    const salario = Number(snap.salario);
    resultado.set(matricula, {
      ...c,
      nome: texto(snap.nome) ?? c.nome,
      // Quem a rescisão dos Movimentos marcou como Demitido continua assim (ver marcarDemitidosPelosMovimentos).
      situacao: c.situacao === "Demitido" ? c.situacao : (texto(snap.situacao) ?? c.situacao),
      salario: Number.isFinite(salario) && salario > 0 ? salario : c.salario,
      admissao: texto(snap.admissao) ?? c.admissao,
      dataDemissao: "data_demissao" in snap ? texto(snap.data_demissao) : c.dataDemissao,
      dados,
    });
  }
  return resultado;
}
