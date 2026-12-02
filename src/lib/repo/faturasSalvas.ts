import { randomUUID } from "node:crypto";
import type { PreviaTotalPorCcusto } from "../calc/faturaCompetencia";
import type { CalculatedLine } from "../calc/engine";
import { lerCamposSalvos, type CamposCompartilhados } from "../camposCompartilhados";
import { ensureSchema, getDb } from "../db";

export interface FaturaSalva {
  id: string;
  competencia: string;
  usuarioEmail: string;
  usuarioNome: string;
  lines: CalculatedLine[];
  warnings: string[];
  salvoEm: string;
  /** true = essa entrada não vale mais como a versão ativa de quem salvou (descartada manualmente, ou por um reenvio de Movimentos) — continua na timeline, só não é usada em nenhum cálculo/PDF. */
  descartada: boolean;
  /** Total já cobrado na Prévia correspondente, por Ccusto, congelado no momento de salvar — ver calcularPreviaTotalFaturaPorCcusto em faturaCompetencia.ts. Array vazio quando não havia Prévia (ou é a própria Prévia, ou a foto é antiga). */
  previaTotalFaturaPorCcusto: PreviaTotalPorCcusto[];
  /** % a deduzir, adiantamento e base das retenções como estavam no momento de salvar (ver camposCompartilhados.ts). null = versão de antes de esses valores serem guardados junto. */
  campos: CamposCompartilhados | null;
  /** Códigos dos centros de custo congelados nesta foto. null = a competência inteira; preenchido = só esses ficam congelados e os demais seguem ao vivo (ver carregarEngineLines). */
  ccustos: string[] | null;
}

interface Row {
  id: string;
  competencia: string;
  usuario_email: string;
  usuario_nome: string;
  lines: string;
  warnings: string;
  salvo_em: string;
  descartada: boolean;
  previa_total_fatura: string;
  campos: string | null;
  ccustos: string | null;
}

function toFaturaSalva(row: Row): FaturaSalva {
  return {
    id: row.id,
    competencia: row.competencia,
    usuarioEmail: row.usuario_email,
    usuarioNome: row.usuario_nome,
    lines: JSON.parse(row.lines) as CalculatedLine[],
    warnings: JSON.parse(row.warnings) as string[],
    salvoEm: row.salvo_em,
    descartada: row.descartada,
    previaTotalFaturaPorCcusto: JSON.parse(row.previa_total_fatura) as PreviaTotalPorCcusto[],
    campos: lerCamposSalvos(row.campos),
    ccustos: row.ccustos ? (JSON.parse(row.ccustos) as string[]) : null,
  };
}

/**
 * Foto congelada ATIVA dessa competência, mas só a do usuário dado — cada usuário vê a própria
 * versão salva, nunca a de outro (dois usuários salvando a mesma competência não se sobrescrevem
 * mais, ver salvarFatura). É sempre a entrada mais recente desse usuário: se a mais recente foi
 * descartada, retorna null (cálculo ao vivo) mesmo que exista uma mais antiga ainda não
 * descartada — descartar quer dizer "quero o cálculo ao vivo agora", não "volta pro save anterior".
 */
export async function getFaturaSalvaDoUsuario(competencia: string, usuarioEmail: string): Promise<FaturaSalva | null> {
  await ensureSchema();
  const rows = await getDb()<Row[]>`
    SELECT * FROM faturas_salvas
    WHERE competencia = ${competencia} AND usuario_email = ${usuarioEmail}
    ORDER BY salvo_em DESC
    LIMIT 1
  `;
  const row = rows[0];
  if (!row || row.descartada) return null;
  return toFaturaSalva(row);
}

/**
 * Uma foto salva específica dessa competência, de QUALQUER usuário (inclusive substituída/descartada) — pra um usuário abrir,
 * só pra ver, a versão que outra pessoa salvou (link "Ver esta versão" da timeline). Não muda a versão ativa de ninguém.
 * null quando o id não existe ou é de outra competência.
 */
export async function getFaturaSalvaPorId(competencia: string, id: string): Promise<FaturaSalva | null> {
  await ensureSchema();
  const rows = await getDb()<Row[]>`SELECT * FROM faturas_salvas WHERE id = ${id} AND competencia = ${competencia} LIMIT 1`;
  return rows[0] ? toFaturaSalva(rows[0]) : null;
}

/**
 * Copia uma foto salva (de qualquer usuário) como uma NOVA entrada atribuída a `usuario` — vira a versão ativa dele, igual a um
 * "Salvar" feito com os mesmos números. A original continua intacta na timeline (nunca é alterada nem tomada de quem salvou).
 * null quando o id não existe ou é de outra competência.
 */
export async function adotarFaturaSalva(competencia: string, id: string, usuario: { email: string; nome: string }): Promise<FaturaSalva | null> {
  await ensureSchema();
  const novoId = randomUUID();
  const rows = await getDb()<Row[]>`
    INSERT INTO faturas_salvas (id, competencia, usuario_email, usuario_nome, lines, warnings, salvo_em, descartada, previa_total_fatura, campos, ccustos)
    SELECT ${novoId}, competencia, ${usuario.email}, ${usuario.nome}, lines, warnings, now(), false, previa_total_fatura, campos, ccustos
    FROM faturas_salvas
    WHERE id = ${id} AND competencia = ${competencia}
    RETURNING *
  `;
  return rows[0] ? toFaturaSalva(rows[0]) : null;
}

/**
 * Salva uma NOVA foto da competência, atribuída a quem salvou — nunca sobrescreve uma foto já existente (nem a de outro usuário, nem uma anterior deste mesmo usuário): fica tudo na timeline (ver listTimelineFaturas).
 * `campos` = % a deduzir, adiantamento e base das retenções no momento de salvar; ficam guardados no banco junto com a versão.
 * `ccustos` = salva SÓ esses centros de custo (`lines` e `previaTotalFaturaPorCcusto` já vêm só com eles): o resto da foto ativa anterior do
 * usuário é preservado (centros de custo salvos antes continuam congelados) e o que nunca foi salvo segue ao vivo. null = a competência inteira.
 */
export async function salvarFatura(
  competencia: string,
  usuario: { email: string; nome: string },
  lines: CalculatedLine[],
  warnings: string[],
  previaTotalFaturaPorCcusto: PreviaTotalPorCcusto[],
  campos: CamposCompartilhados | null = null,
  ccustos: string[] | null = null,
): Promise<FaturaSalva> {
  await ensureSchema();
  const id = randomUUID();
  let linesFinais = lines;
  let previaFinal = previaTotalFaturaPorCcusto;
  let ccustosFinais = ccustos;
  if (ccustos) {
    const anterior = await getFaturaSalvaDoUsuario(competencia, usuario.email);
    if (anterior) {
      const novos = new Set(ccustos);
      linesFinais = [...anterior.lines.filter((l) => !novos.has(l.ccustoCodigo)), ...lines];
      previaFinal = [...anterior.previaTotalFaturaPorCcusto.filter((p) => !novos.has(p.ccustoCodigo)), ...previaTotalFaturaPorCcusto];
      // Foto anterior da competência inteira continua inteira (só os centros de custo salvos agora são atualizados); parcial acumula.
      ccustosFinais = anterior.ccustos ? [...new Set([...anterior.ccustos, ...ccustos])] : null;
    }
  }
  const rows = await getDb()<Row[]>`
    INSERT INTO faturas_salvas (id, competencia, usuario_email, usuario_nome, lines, warnings, salvo_em, descartada, previa_total_fatura, campos, ccustos)
    VALUES (${id}, ${competencia}, ${usuario.email}, ${usuario.nome}, ${JSON.stringify(linesFinais)}, ${JSON.stringify(warnings)}, now(), false, ${JSON.stringify(previaFinal)}, ${campos ? JSON.stringify(campos) : null}, ${ccustosFinais ? JSON.stringify(ccustosFinais) : null})
    RETURNING *
  `;
  return toFaturaSalva(rows[0]);
}

/** Descarta a versão ativa do usuário dado — ele volta a ver o cálculo ao vivo dessa competência. Não apaga nada: a entrada continua na timeline, só marcada como descartada. Não afeta a versão de outros usuários. */
export async function descartarFaturaSalva(competencia: string, usuarioEmail: string): Promise<void> {
  await ensureSchema();
  await getDb()`
    UPDATE faturas_salvas SET descartada = true
    WHERE id = (
      SELECT id FROM faturas_salvas
      WHERE competencia = ${competencia} AND usuario_email = ${usuarioEmail}
      ORDER BY salvo_em DESC
      LIMIT 1
    )
  `;
}

/**
 * Remove um evento específico de uma matrícula da foto congelada ativa do usuário — usado quando
 * o usuário exclui um evento da fatura depois de já ter salvo. Sempre remove TODAS as linhas
 * CalculatedLine que combinem (matricula, evento). Retorna true se a fatura salva existia e foi
 * alterada; false quando não há fatura ativa ou o evento não estava presente.
 */
export async function removerEventoDaFaturaSalva(
  competencia: string,
  usuarioEmail: string,
  matricula: number,
  evento: string,
): Promise<boolean> {
  await ensureSchema();
  const salva = await getFaturaSalvaDoUsuario(competencia, usuarioEmail);
  if (!salva) return false;

  const novasLines = salva.lines.filter((l) => !(l.matricula === matricula && l.evento === evento));
  if (novasLines.length === salva.lines.length) return false;

  await getDb()`
    UPDATE faturas_salvas
    SET lines = ${JSON.stringify(novasLines)}
    WHERE id = ${salva.id}
  `;
  return true;
}

/** Toda a timeline de faturas salvas dessa competência — de todos os usuários, mais recente primeiro, inclusive as já descartadas (pra manter o histórico visível de quem salvou o quê). */
export async function listTimelineFaturas(competencia: string): Promise<FaturaSalva[]> {
  await ensureSchema();
  const rows = await getDb()<Row[]>`SELECT * FROM faturas_salvas WHERE competencia = ${competencia} ORDER BY salvo_em DESC`;
  return rows.map(toFaturaSalva);
}

/**
 * Todas as competências que têm alguma fatura salva (de qualquer usuário, ativa ou descartada) — a tela de Faturamento usa pra listar também as que
 * perderam os lançamentos (excluídas, ver excluirCompetencia em repo/movimentos.ts) mas ainda têm a foto congelada pra restaurar.
 */
export async function listCompetenciasComVersaoSalva(): Promise<string[]> {
  await ensureSchema();
  const rows = await getDb()<{ competencia: string }[]>`SELECT DISTINCT competencia FROM faturas_salvas`;
  return rows.map((r) => r.competencia).filter((c) => c.trim() !== "");
}

/** Quais das competências dadas têm fatura ativa salva PELO PRÓPRIO usuário — usado pro selo "salva" no seletor de competência (cada usuário só vê o selo da própria versão, ver getFaturaSalvaDoUsuario). */
export async function listMinhasCompetenciasComFaturaSalva(competencias: string[], usuarioEmail: string): Promise<Set<string>> {
  if (competencias.length === 0 || !usuarioEmail) return new Set();
  await ensureSchema();
  const rows = await getDb()<{ competencia: string; descartada: boolean }[]>`
    SELECT DISTINCT ON (competencia) competencia, descartada
    FROM faturas_salvas
    WHERE competencia = ANY(${competencias}) AND usuario_email = ${usuarioEmail}
    ORDER BY competencia, salvo_em DESC
  `;
  return new Set(rows.filter((r) => !r.descartada).map((r) => r.competencia));
}

/** Quais das competências dadas têm fatura ativa de QUALQUER usuário — usado pra avisar antes de um reenvio de Movimentos descartar essas fotos (ver replaceMovimentosPorCompetencia), já que o reenvio afeta todo mundo que tiver uma versão ativa, não só quem está reenviando. */
export async function listCompetenciasComFaturaSalva(competencias: string[]): Promise<Set<string>> {
  if (competencias.length === 0) return new Set();
  await ensureSchema();
  const rows = await getDb()<{ competencia: string; descartada: boolean }[]>`
    SELECT DISTINCT ON (competencia, usuario_email) competencia, usuario_email, descartada
    FROM faturas_salvas
    WHERE competencia = ANY(${competencias})
    ORDER BY competencia, usuario_email, salvo_em DESC
  `;
  return new Set(rows.filter((r) => !r.descartada).map((r) => r.competencia));
}
