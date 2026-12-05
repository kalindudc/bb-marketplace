export function option(args: readonly string[], ...names: string[]): string | undefined {
  let value: string | undefined;
  for (const [i, arg] of args.entries()) {
    if (arg === "--") break;
    for (const name of names) {
      if (arg === name) value = args[i + 1];
      else if (arg.startsWith(`${name}=`)) value = arg.slice(name.length + 1);
      else if (/^-[^-]$/.test(name) && arg.startsWith(name)) value = arg.slice(name.length);
    }
  }
  return value;
}

export function positionals(args: readonly string[], valueFlags: readonly string[]): string[] {
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") return [...words, ...args.slice(i + 1)];
    if (valueFlags.includes(arg)) i++;
    else if (!arg.startsWith("-")) words.push(arg);
  }
  return words;
}

export function booleanFlag(args: readonly string[], names: readonly string[], valueFlags: readonly string[]): boolean {
  let enabled = false;
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    const [flag, value] = args[i].split("=", 2);
    if (valueFlags.includes(flag) && value === undefined) i++;
    else if (names.includes(flag)) enabled = value === undefined || value === "true" || value === "1";
  }
  return enabled;
}

export function flagsMatch(args: readonly string[], allowed: readonly string[]): boolean {
  let positional = 0;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i].split("=")[0];
    if (allowed.includes(flag)) {
      if (!args[i].includes("=") && (!args[++i] || args[i].startsWith("-"))) return false;
    } else if (args[i].startsWith("-") || ++positional > 1) return false;
  }
  return positional === 1;
}
