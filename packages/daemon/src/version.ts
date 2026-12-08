import pkg from '../package.json' with { type: 'json' };

/** Bundled into the compiled binary, so `--version` needs no package.json at runtime. */
export const VERSION: string = pkg.version;
