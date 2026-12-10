export function remoteUrl(value: string): URL | undefined {
  const gitUrl = value.trim();
  const scp = /^(?:[^:/@]+@)?([\w.-]+):(?!\/\/)(.+)$/.exec(gitUrl);
  if (/^[a-z]:[\\/]/i.test(gitUrl)) return;
  const parsed = URL.parse(scp ? `ssh://${scp[1]}/${scp[2].replace(/^\//, "")}` : gitUrl);
  if (!parsed || !["http:", "https:", "ssh:", "git:", "git+ssh:"].includes(parsed.protocol) || !parsed.hostname) return;
  parsed.username = parsed.password = parsed.search = parsed.hash = "";
  parsed.hostname = parsed.hostname.toLowerCase();
  return parsed;
}

export function normalizeGitRemote(value: string): string | undefined {
  const url = remoteUrl(value);
  if (!url) return;
  if ((url.protocol === "ssh:" || url.protocol === "git+ssh:") && url.port === "22" ||
      url.protocol === "git:" && url.port === "9418") url.port = "";
  const path = url.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
  if (path.length > 1 && !path.endsWith("/") && !path.includes("//")) return url.host + path;
}
