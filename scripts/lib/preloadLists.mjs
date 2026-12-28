/**
 * D11052 (#11052): shorter preload lists in the frontend build. The entry holds a list of files for every lazy
 * page, and most lists named the scripts the entry itself always loads, which a page never has to fetch.
 * `frontend/vite.config.js` uses this to name each of those once per file and leave it out after that.
 *
 * Once, not never: `scripts/check-spa-live.mjs` reads the names in a build's entry to check that every one is still
 * served, for the build just shipped and the one before it.
 */
export function shorterPreloadLists() {
  const loadedWithEntry = new Set();
  const named = new Set();
  return {
    plugin: {
      name: 'preload-lists',
      enforce: 'pre',
      // Files are named before these lists are written, so a file whose list got shorter would keep its old name.
      augmentChunkHash: (chunk) => (chunk.dynamicImports.length ? 'preload-lists-1' : undefined),
      generateBundle(_options, bundle) {
        loadedWithEntry.clear();
        named.clear();
        const queue = Object.values(bundle).filter((c) => c.type === 'chunk' && c.isEntry).map((c) => c.fileName);
        while (queue.length) {
          const file = queue.pop();
          if (loadedWithEntry.has(file)) continue;
          loadedWithEntry.add(file);
          queue.push(...(bundle[file]?.imports || []));
        }
      },
    },
    /** Vite's `build.modulePreload.resolveDependencies`. It passes scripts only; stylesheets always stay listed. */
    resolveDependencies: (_file, deps, { hostId, hostType }) => (hostType !== 'js' ? deps : deps.filter((dep) => {
      if (!loadedWithEntry.has(dep)) return true;
      const key = `${hostId} ${dep}`;
      if (named.has(key)) return false;
      named.add(key);
      return true;
    })),
  };
}
