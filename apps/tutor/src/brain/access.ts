/**
 * What the claude-code tutor may do besides talk, set with TUTOR_ACCESS:
 * - full (default): every built-in tool, no permission checks. It can open
 *   links, search, clone repos with your git/gh sign-in, and run any command
 *   on this computer. A page or repo it reads could steer it into running
 *   commands, so only use it on a machine you are fine with that on.
 * - web: web search and fetching pages, nothing else. Public GitHub pages work,
 *   private repos and cloning do not.
 * - none: no tools; the tutor only talks and draws, as before.
 */
export type TutorAccess = "full" | "web" | "none";

export function tutorAccess(raw = process.env.TUTOR_ACCESS): TutorAccess {
  const v = raw?.trim().toLowerCase();
  return v === "web" || v === "none" ? v : "full";
}

/** The `claude` CLI flags for an access level. */
export function accessArgs(access: TutorAccess): string[] {
  switch (access) {
    case "none":
      return ["--tools", ""];
    case "web":
      // dontAsk denies anything not listed, since nobody can answer a prompt mid-lesson.
      return ["--tools", "WebSearch,WebFetch", "--allowedTools", "WebSearch,WebFetch", "--permission-mode", "dontAsk"];
    case "full":
      return ["--tools", "default", "--permission-mode", "bypassPermissions"];
  }
}

/** The system-prompt section telling the tutor what it can reach, or "" for none. */
export function accessPrompt(access: TutorAccess): string {
  if (access === "none") return "";
  const reach =
    access === "full"
      ? "You can search the web, open links, and run commands on the student's computer: clone and read GitHub repos (git clone, or gh for private ones), read files, run code."
      : "You can search the web and open links, including public GitHub pages (use raw.githubusercontent.com for a file's text). You cannot run commands or clone repos.";
  return `
# Tools
${reach} When the student gives a link or a repo, or a fact needs checking, go and read it rather than asking them to paste it. Do the tool work first and write nothing before it; then teach from what you found, citing the file or page on the board. Keep a lookup short: read the parts you need, not everything. Never change, push or delete anything the student did not ask you to.
`;
}
