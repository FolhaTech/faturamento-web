import { describe, expect, it } from "vitest";
import { aplicarAlteracao, camposVazios, ehCampo, herdarPercentuaisFatura, lerCamposSalvos, mesclarComPendentes, valoresFaltandoNoServidor } from "./camposCompartilhados";

describe("lerCamposSalvos", () => {
  it("devolve null quando a versão salva não tem os valores guardados (versão antiga) ou o JSON é inválido", () => {
    expect(lerCamposSalvos(null)).toBeNull();
    expect(lerCamposSalvos(undefined)).toBeNull();
    expect(lerCamposSalvos("")).toBeNull();
    expect(lerCamposSalvos("{nao é json")).toBeNull();
    expect(lerCamposSalvos("[]")).toBeNull();
    expect(lerCamposSalvos("42")).toBeNull();
    expect(lerCamposSalvos("null")).toBeNull();
  });

  it("lê o que foi guardado ao salvar", () => {
    const guardado = JSON.stringify({
      percentual: { "90103375": "20,5" },
      adiantamento: { "90103375": "1.500,00" },
      base: { "0001": "9.274,42" },
      iss: { "0001": "1.821,73" },
      percentualFatura: { "0001": "20" },
    });
    expect(lerCamposSalvos(guardado)).toEqual({
      percentual: { "90103375": "20,5" },
      adiantamento: { "90103375": "1.500,00" },
      base: { "0001": "9.274,42" },
      iss: { "0001": "1.821,73" },
      percentualFatura: { "0001": "20" },
    });
  });

  it("versão salva antes do campo ISS existir (JSON sem a chave iss) volta com o ISS vazio", () => {
    const antigo = JSON.stringify({ percentual: { "1": "10" }, adiantamento: {}, base: { "0001": "9.274,42" } });
    expect(lerCamposSalvos(antigo)).toEqual({ percentual: { "1": "10" }, adiantamento: {}, base: { "0001": "9.274,42" }, iss: {}, percentualFatura: {}, descontarRescisao: {}, grossUp: {} });
  });

  it("chave inss de uma versão que gravou o campo errado antes é ignorada", () => {
    const guardado = JSON.stringify({ percentual: { "1": "10" }, inss: { "0001": "7.234,83" } });
    expect(lerCamposSalvos(guardado)).toEqual({ percentual: { "1": "10" }, adiantamento: {}, base: {}, iss: {}, percentualFatura: {}, descontarRescisao: {}, grossUp: {} });
  });

  it("um JSON vazio é uma foto válida de 'nada digitado' (diferente de não ter foto)", () => {
    expect(lerCamposSalvos("{}")).toEqual({ percentual: {}, adiantamento: {}, base: {}, iss: {}, percentualFatura: {}, descontarRescisao: {}, grossUp: {} });
  });

  it("ignora campos desconhecidos, valores vazios e o que não é texto", () => {
    const guardado = JSON.stringify({ percentual: { "1": "10", "2": "", "3": "  ", "4": 5, "5": null }, adiantamento: "lixo", outro: { "1": "x" } });
    expect(lerCamposSalvos(guardado)).toEqual({ percentual: { "1": "10" }, adiantamento: {}, base: {}, iss: {}, percentualFatura: {}, descontarRescisao: {}, grossUp: {} });
  });
});

describe("ehCampo / camposVazios", () => {
  it("aceita só os quatro campos conhecidos", () => {
    expect(ehCampo("percentual")).toBe(true);
    expect(ehCampo("adiantamento")).toBe(true);
    expect(ehCampo("base")).toBe(true);
    expect(ehCampo("iss")).toBe(true);
    expect(ehCampo("inss")).toBe(false); // o INSS não é digitável: só o ISS
    expect(ehCampo("outro")).toBe(false);
    expect(ehCampo(undefined)).toBe(false);
    expect(ehCampo(3)).toBe(false);
  });

  it("camposVazios devolve objetos independentes a cada chamada", () => {
    const a = camposVazios();
    a.percentual["1"] = "10";
    expect(camposVazios().percentual).toEqual({});
  });
});

describe("aplicarAlteracao", () => {
  it("grava o texto como foi digitado, sem mexer no original", () => {
    const original = { "1": "10" };
    const novo = aplicarAlteracao(original, "2", "20,5");
    expect(novo).toEqual({ "1": "10", "2": "20,5" });
    expect(original).toEqual({ "1": "10" });
  });

  it("sobrescreve a chave existente", () => {
    expect(aplicarAlteracao({ "1": "10" }, "1", "15")).toEqual({ "1": "15" });
  });

  it("null, vazio ou só espaços apagam a chave", () => {
    expect(aplicarAlteracao({ "1": "10", "2": "5" }, "1", null)).toEqual({ "2": "5" });
    expect(aplicarAlteracao({ "1": "10" }, "1", "")).toEqual({});
    expect(aplicarAlteracao({ "1": "10" }, "1", "   ")).toEqual({});
  });

  it("apagar chave que não existe não muda nada", () => {
    expect(aplicarAlteracao({ "1": "10" }, "9", null)).toEqual({ "1": "10" });
  });
});

describe("mesclarComPendentes", () => {
  it("sem pendentes, o servidor manda (o que os outros digitaram aparece)", () => {
    const local = { "1": "10" };
    const servidor = { "1": "10", "2": "30" };
    expect(mesclarComPendentes(local, servidor, new Set())).toEqual({ "1": "10", "2": "30" });
  });

  it("valor que o servidor não tem mais (outro usuário apagou) some da tela", () => {
    expect(mesclarComPendentes({ "1": "10" }, {}, new Set())).toEqual({});
  });

  it("chave pendente fica como está na tela, mesmo que o servidor tenha outro valor", () => {
    const local = { "1": "12" };
    const servidor = { "1": "10", "2": "30" };
    expect(mesclarComPendentes(local, servidor, new Set(["1"]))).toEqual({ "1": "12", "2": "30" });
  });

  it("chave pendente apagada na tela continua apagada, mesmo que o servidor ainda tenha o valor", () => {
    const local = {};
    const servidor = { "1": "10", "2": "30" };
    expect(mesclarComPendentes(local, servidor, new Set(["1"]))).toEqual({ "2": "30" });
  });

  it("chave pendente digitada aqui que o servidor ainda não tem é mantida", () => {
    expect(mesclarComPendentes({ "7": "5" }, {}, new Set(["7"]))).toEqual({ "7": "5" });
  });

  it("não altera os objetos recebidos", () => {
    const local = { "1": "12" };
    const servidor = { "1": "10" };
    mesclarComPendentes(local, servidor, new Set(["1"]));
    expect(local).toEqual({ "1": "12" });
    expect(servidor).toEqual({ "1": "10" });
  });
});

describe("valoresFaltandoNoServidor", () => {
  it("devolve só o que o servidor ainda não tem", () => {
    const antigos = { "1": "10", "2": "20", "3": "30" };
    const servidor = { "2": "25" };
    expect(valoresFaltandoNoServidor(antigos, servidor)).toEqual({ "1": "10", "3": "30" });
  });

  it("nunca sobrescreve um valor que o servidor já tem", () => {
    expect(valoresFaltandoNoServidor({ "1": "99" }, { "1": "10" })).toEqual({});
  });

  it("ignora valores vazios e lixo que não é texto", () => {
    const antigos = { "1": "", "2": "  ", "3": 5, "4": null, "5": "7" } as unknown as Record<string, string>;
    expect(valoresFaltandoNoServidor(antigos, {})).toEqual({ "5": "7" });
  });

  it("sem nada guardado no navegador, não há o que enviar", () => {
    expect(valoresFaltandoNoServidor({}, { "1": "10" })).toEqual({});
  });
});

describe("herdarPercentuaisFatura", () => {
  const a = (competencia: string, chave: string, valor: string) => ({ competencia, chave, valor });

  it("a Prévia nova herda o % da Prévia anterior do mesmo centro de custo", () => {
    expect(herdarPercentuaisFatura({}, [a("09/2026 (Prévia)", "25", "20")], "10/2026 (Prévia)")).toEqual({ "25": "20" });
  });

  it("herda da Prévia mais recente anterior, não da mais antiga", () => {
    const anteriores = [a("07/2026 (Prévia)", "25", "10"), a("09/2026 (Prévia)", "25", "20"), a("08/2026 (Prévia)", "25", "15")];
    expect(herdarPercentuaisFatura({}, anteriores, "10/2026 (Prévia)")).toEqual({ "25": "20" });
  });

  it("ordena por ano e mês, não pelo texto (12/2025 vem antes de 01/2026)", () => {
    const anteriores = [a("12/2025 (Prévia)", "25", "5"), a("01/2026 (Prévia)", "25", "8")];
    expect(herdarPercentuaisFatura({}, anteriores, "02/2026 (Prévia)")).toEqual({ "25": "8" });
  });

  it("nunca olha pra frente: mudar o % num mês não altera meses já passados", () => {
    expect(herdarPercentuaisFatura({}, [a("10/2026 (Prévia)", "25", "30")], "09/2026 (Prévia)")).toEqual({});
    expect(herdarPercentuaisFatura({}, [a("09/2026 (Prévia)", "25", "30")], "09/2026 (Prévia)")).toEqual({});
  });

  it("o valor próprio da competência vence o herdado (inclusive 0 = sem dedução)", () => {
    const anteriores = [a("09/2026 (Prévia)", "25", "20")];
    expect(herdarPercentuaisFatura({ "25": "0" }, anteriores, "10/2026 (Prévia)")).toEqual({ "25": "0" });
    expect(herdarPercentuaisFatura({ "25": "35" }, anteriores, "10/2026 (Prévia)")).toEqual({ "25": "35" });
  });

  it("um 0 herdado continua sendo 'sem dedução' nos meses seguintes", () => {
    expect(herdarPercentuaisFatura({}, [a("09/2026 (Prévia)", "25", "0")], "10/2026 (Prévia)")).toEqual({ "25": "0" });
  });

  it("cada centro de custo herda o seu, de meses diferentes se for o caso", () => {
    const anteriores = [a("08/2026 (Prévia)", "25", "20"), a("09/2026 (Prévia)", "30", "12,5")];
    expect(herdarPercentuaisFatura({}, anteriores, "10/2026 (Prévia)")).toEqual({ "25": "20", "30": "12,5" });
  });

  it("ignora valor vazio e competência que não é MM/AAAA, e não altera o objeto original", () => {
    const proprios = { "99": "1" };
    const r = herdarPercentuaisFatura(proprios, [a("08/2026 (Prévia)", "25", "  "), a("sem data", "26", "9")], "10/2026 (Prévia)");
    expect(r).toEqual({ "99": "1" });
    expect(herdarPercentuaisFatura(proprios, [a("08/2026 (Prévia)", "25", "20")], "10/2026 (Prévia)")).not.toBe(proprios);
    expect(proprios).toEqual({ "99": "1" });
  });

  it("competência atual sem data devolve os próprios, sem herdar", () => {
    expect(herdarPercentuaisFatura({}, [a("09/2026 (Prévia)", "25", "20")], "sem data")).toEqual({});
  });
});
