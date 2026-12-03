import { CAMPOS_COLABORADOR } from "../colaboradorFields";
import type { DadosColaborador } from "../types";
import { readWorkbookGrid, type SheetGrid } from "./grid";
import { asDateString, asNumber, asString, detectHeaderRow, headerMap } from "./readTable";

/** Admissão e rescisão de um colaborador, como vêm da planilha "Empregados em Excel" do sistema de folha. */
export interface VinculoEmpregado {
  matricula: number;
  /** Data de admissão (AAAA-MM-DD) — null quando a linha não traz. */
  admissao: string | null;
  /** Data de demissão/rescisão (AAAA-MM-DD) — null = sem demissão na planilha. */
  dataDemissao: string | null;
  /** Motivo da demissão, como escrito na planilha. */
  motivoDemissao: string | null;
}

export interface ResultadoParseEmpregados {
  vinculos: VinculoEmpregado[];
  /** Linhas ignoradas (sem Cód Epr válido) — só pra informar no resumo do upload. */
  linhasIgnoradas: number;
  /** Matrículas repetidas na planilha: vale a última linha. */
  duplicadas: number;
}

const COLUNAS = {
  matricula: "Cód Epr",
  admissao: "Admissão",
  dataDemissao: "Data Demissão",
  motivoDemissao: "Motivo Demissão",
} as const;

function lerMatricula(valor: unknown): number | null {
  const n = typeof valor === "number" ? valor : Number(String(valor ?? "").replace(/\D/g, ""));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Lê as colunas Cód Epr (matrícula), Admissão, Data Demissão e Motivo Demissão de uma aba de "Empregados em Excel". */
export function parseVinculosDaAba(sheet: SheetGrid): ResultadoParseEmpregados {
  const linhaCabecalho = detectHeaderRow(sheet, [COLUNAS.matricula]);
  const h = headerMap(sheet, linhaCabecalho);
  const faltando = Object.values(COLUNAS).filter((c) => !h.has(c));
  if (faltando.length > 0) {
    throw new Error(`Colunas não encontradas na planilha: ${faltando.join(", ")}. Envie o arquivo "Empregados em Excel" exportado do sistema de folha.`);
  }

  const porMatricula = new Map<number, VinculoEmpregado>();
  let linhasIgnoradas = 0;
  let duplicadas = 0;
  for (let r = linhaCabecalho + 1; r < sheet.rows.length; r++) {
    const linha = sheet.rows[r] ?? [];
    if (linha.every((v) => v === null || v === undefined || v === "")) continue;
    const matricula = lerMatricula(linha[h.get(COLUNAS.matricula)!]);
    if (matricula === null) {
      linhasIgnoradas++;
      continue;
    }
    if (porMatricula.has(matricula)) duplicadas++;
    porMatricula.set(matricula, {
      matricula,
      admissao: asDateString(linha[h.get(COLUNAS.admissao)!] ?? null),
      dataDemissao: asDateString(linha[h.get(COLUNAS.dataDemissao)!] ?? null),
      motivoDemissao: asString(linha[h.get(COLUNAS.motivoDemissao)!] ?? null),
    });
  }
  return { vinculos: [...porMatricula.values()], linhasIgnoradas, duplicadas };
}

async function lerAbaEmpregados(buffer: Buffer): Promise<SheetGrid> {
  const grid = await readWorkbookGrid(buffer);
  const sheet = grid.getSheet(["Empregados em Excel"]) ?? (grid.sheetNames.length === 1 ? grid.requireSheet([grid.sheetNames[0]]) : null);
  if (!sheet) throw new Error(`Aba "Empregados em Excel" não encontrada. Abas disponíveis: ${grid.sheetNames.join(", ")}`);
  return sheet;
}

export async function parseEmpregadosFile(buffer: Buffer): Promise<ResultadoParseEmpregados> {
  return parseVinculosDaAba(await lerAbaEmpregados(buffer));
}

/** Centro de Custo continua sendo o do sistema (um centro de custo genérico é reaproveitado por várias empresas). O Tomador (Cód Serviço) vem da planilha: é ele que muda o regime — Terceiro (FPAS 515) ou Temporário (FPAS 655). */
const CAMPOS_FATURAMENTO = new Set(["cod_ccusto", "descricao_ccusto"]);
/**
 * A planilha é a fonte da verdade no envio de empregados: toda coluna que ela traz sobrescreve o cadastro, inclusive célula vazia
 * (apaga o valor antigo). Só estes campos nunca são apagados por uma célula vazia — o cadastro depende deles (identificação, situação,
 * salário e admissão) e uma linha em branco deles é mais provável de ser erro de exportação do que uma mudança.
 */
const CAMPOS_NUNCA_LIMPAR = new Set(["cod_emp", "cod_epr", "nome", "situacao", "salario", "admissao", "tipo_empregado", "cod_servico", "descricao_servico"]);

export async function parseCadastrosEmpregadosFile(buffer: Buffer) {
  const sheet = await lerAbaEmpregados(buffer);
  const cabecalho = detectHeaderRow(sheet, ["Cód Epr"]);
  const titulos = (sheet.rows[cabecalho] ?? []).map((v) => asString(v));
  const colunaMatricula = titulos.indexOf("Cód Epr");
  const colunaNome = titulos.indexOf("Nome");
  if (colunaMatricula < 0 || colunaNome < 0) throw new Error("A planilha precisa conter as colunas Cód Epr e Nome.");

  const campos = CAMPOS_COLABORADOR.filter((campo) => !CAMPOS_FATURAMENTO.has(campo.key)).map((campo) => {
    const coluna = campo.key === "categoria2"
      ? titulos.indexOf("Categoria2") >= 0 ? titulos.indexOf("Categoria2") : titulos.indexOf("Categoria", titulos.indexOf("Categoria") + 1)
      : titulos.indexOf(campo.label);
    return { ...campo, coluna };
  }).filter((campo) => campo.coluna >= 0);
  const porMatricula = new Map<number, { matricula: number; dados: DadosColaborador }>();
  let linhasIgnoradas = 0;
  let duplicadas = 0;

  for (const linha of sheet.rows.slice(cabecalho + 1)) {
    if (!linha?.some((v) => v != null && v !== "")) continue;
    const matricula = lerMatricula(linha[colunaMatricula]);
    if (matricula === null || matricula > 2147483647 || !asString(linha[colunaNome])) {
      linhasIgnoradas++;
      continue;
    }
    const dados: DadosColaborador = {};
    for (const campo of campos) {
      const celula = linha[campo.coluna] ?? null;
      if (asString(celula) === null) {
        if (!CAMPOS_NUNCA_LIMPAR.has(campo.key)) dados[campo.key] = null;
        continue;
      }
      const valor = campo.tipo === "number" ? asNumber(celula)
        : campo.tipo === "date" && !["cidade_nascimento", "pais_nascimento", "motivo_demissao"].includes(campo.key)
          ? asDateString(celula) : asString(celula);
      if (campo.key === "cod_servico") {
        // Cód Serviço é número inteiro (código do Tomador); texto que não seja número não troca o Tomador de ninguém.
        const codigo = Number(String(valor).trim());
        if (Number.isInteger(codigo) && codigo > 0) dados[campo.key] = codigo;
        continue;
      }
      if (valor !== null) dados[campo.key] = valor;
    }
    if (porMatricula.has(matricula)) duplicadas++;
    porMatricula.set(matricula, { matricula, dados });
  }
  return { cadastros: [...porMatricula.values()], linhasIgnoradas, duplicadas };
}
