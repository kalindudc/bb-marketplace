import { shellQuote } from "./sandbox";
import { isAgentRavenSetting } from "../shared/raven";
import type { ShellCommand } from "./shell";

export function bbPositionals(argv: string[]): string[] {
  if (argv[0] !== "bb") return argv;
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (["--input-file", "--project", "--host", "--server", "--url", "--token"].includes(argv[i])) i++;
    else if (!argv[i].startsWith("--")) words.push(argv[i]);
  }
  return words;
}
export function bbControlPositionals(argv: string[]): string[] {
  const words = bbPositionals(argv);
  return words[0] === "bb" && words[1] === "plugin" && words[2] === "run" && words[3] === "tavern" ? ["bb", ...words.slice(3)] : words;
}
export function agentRavenSetup(words: string[]): boolean {
  if (words[0] !== "bb" || words[1] !== "tavern") return false;
  if (words[2] === "setup" && words[3] === "apply") return words.length === 5;
  return words[2] === "settings" && words[3] === "set" && words.length > 4 &&
    words.slice(4).every(word => word.includes("=") && isAgentRavenSetting(word.split("=", 1)[0]));
}
export function agentProgram(argv: string[]): boolean {
  const help = argv.includes("--help") || argv.includes("--version");
  argv = bbControlPositionals(argv);
  const [program, sub, action] = argv;
  if (program === "cortex") return ["ls", "show", "search", "recall", "schema", "doctor", "watch", "memory", "add", "update", "edit"].includes(sub);
  if (program !== "bb") return false;
  if (help || agentRavenSetup(argv)) return true;
  if (sub === "plugin" && action === "rpc") return ["list", "show"].includes(argv[3]) || argv[3] === "call" && argv[4] === "burn" && argv[5] === "usage";
  if (sub === "secrets" && action === "request") return true;
  if (["settings", "lan", "secrets"].includes(sub)) return ["show", "status", "list"].includes(action);
  return ["status", "guide", "help", "--help", "--version", "flare", "browser-automation", "journal"].includes(sub) ||
    ["show", "list", "log", "logs", "context", "help", "status", "--help"].includes(action) ||
    sub === "thread" && ["tell", "send", "wait"].includes(action) ||
    sub === "tavern" && (["quests", "stop-all"].includes(action) || action === "settings" && argv[3] === "get" || action === "setup" && ["discover", "propose"].includes(argv[3])) ||
    sub === "shuttle" && ["prs", "board", "boards"].includes(action) ||
    ["automation", "automations"].includes(sub) && action === "runs" ||
    sub === "browser" && action === "instances" ||
    sub === "tavern" && action === "journal" && ["export", "show", "list"].includes(argv[3]);
}
export function nestedCommands(command: ShellCommand): string[] {
  const argv = command.argv, [program] = argv;
  const source = (args: string[]) => args.map(shellQuote).join(" ");
  if (program === "env" && /^(?:-S|--split-string)(?:=|$)|^-S./.test(argv[1] ?? "")) {
    const exact = argv[1] === "-S" || argv[1] === "--split-string";
    const words = exact ? argv[2] : argv[1].replace(/^(?:--split-string=|-S=?)/, "");
    if (words) return [words + " " + source(argv.slice(exact ? 3 : 2))];
  }
  if (program === "find") {
    const found: string[] = [];
    for (let i = 1; i < argv.length; i++) if (["-exec", "-execdir", "-ok", "-okdir"].includes(argv[i])) {
      let end = i + 1; while (end < argv.length && ![";", "+"].includes(argv[end])) end++;
      found.push(source(argv.slice(i + 1, end))); i = end;
    }
    return found;
  }
  if (program === "ssh") {
    const valueFlags = new Set(["-B", "-b", "-c", "-D", "-E", "-e", "-F", "-I", "-i", "-J", "-L", "-l", "-m", "-O", "-o", "-p", "-R", "-S", "-W", "-w"]);
    let i = 1;
    for (; argv[i]?.startsWith("-"); i++) {
      if (argv[i] === "--") { i++; break; }
      if (valueFlags.has(argv[i])) i++;
    }
    return i + 1 < argv.length ? [argv.slice(i + 1).join(" ")] : [];
  }
  if (["su", "runuser", "script", "flock"].includes(program)) {
    const i = argv.findIndex(arg => /^(?:-c|--command)(?:=|$)/.test(arg));
    if (i >= 0) {
      const command = argv[i].includes("=") ? argv[i].slice(argv[i].indexOf("=") + 1) : argv[i + 1];
      return command ? [command] : [];
    }
  }
  if (["parallel", "watch"].includes(program)) {
    let i = 1;
    while (argv[i]?.startsWith("-")) { const option = argv[i++]; if (["-n", "--interval", "-j", "--jobs", "--delay"].includes(option)) i++; }
    let end = argv.indexOf(":::"); if (end < 0) end = argv.length;
    return i < end ? [source(argv.slice(i, end))] : [];
  }
  const generated = /^\$\(\s*echo\s+(\w+)\s*\)$/.exec(program ?? "");
  return generated ? [source([generated[1], ...argv.slice(1)])] : [];
}
