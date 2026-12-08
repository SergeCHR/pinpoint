/** A command line for the user to read or paste: POSIX shell quoting, or double quotes on Windows. */
export function displayCommand(argv: string[], platform: NodeJS.Platform = process.platform): string {
  return argv.map((a) => (platform === 'win32' ? winQuote(a) : shQuote(a))).join(' ');
}

export function shQuote(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

function winQuote(arg: string): string {
  return /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : `"${arg}"`;
}

export interface Invocation {
  file: string;
  args: string[];
  /** Pass `args` to Windows as written, without the usual per-argument quoting. */
  verbatim: boolean;
}

/**
 * How to run a program from Windows without a shell. A `.cmd`/`.bat` shim (npm installs `claude.cmd`)
 * can only run through cmd.exe, which takes one verbatim command line: each argument goes in double
 * quotes (Windows paths can't contain them), and `/s` strips just the outer pair.
 */
export function invocation(
  file: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  comspec = 'cmd.exe',
): Invocation {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(file)) return { file, args, verbatim: false };
  const line = [file, ...args].map((a) => `"${a}"`).join(' ');
  return { file: comspec, args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}
