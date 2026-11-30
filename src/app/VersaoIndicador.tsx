/** Selo discreto com a versão da aplicação (package.json) e o commit publicado. */
export function VersaoIndicador() {
  const versao = process.env.NEXT_PUBLIC_APP_VERSION;
  const commit = process.env.NEXT_PUBLIC_APP_COMMIT;

  return (
    <div
      title={commit ? `Versão ${versao} · commit ${commit}` : `Versão ${versao}`}
      className="pointer-events-none fixed bottom-2 right-3 z-50 select-none rounded bg-white/80 px-2 py-0.5 text-[11px] text-neutral-400 print:hidden"
    >
      v{versao}
      {commit && <span className="ml-1 font-mono">({commit})</span>}
    </div>
  );
}
