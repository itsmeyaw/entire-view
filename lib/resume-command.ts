/**
 * Resume-command builder — SEAM 3 safe convenience (#9).
 *
 * Produces the exact terminal command a user can paste to continue a session,
 * WITHOUT mutating any git or `entire` state. entire's resume is branch-scoped:
 * per `entire-cli/README.md` ("### 4. Resume a Previous Session") the command is
 *
 *     entire session resume <branch>
 *
 * which "Switch[es] to a branch, restore[s] the latest checkpointed session
 * metadata, and show[s] command(s)" (README command table). We therefore build
 * the command from the branch the session lives on. The `session` is accepted
 * (and documented) so callers pass full context, but the command text is
 * branch-scoped by entire's design.
 *
 * This is a PURE function: it only formats a string. It is the highest-value
 * unit under test for #9.
 */

import type { Session } from "@/shared/snapshot";

/** Input for {@link buildResumeCommand}. */
export interface ResumeCommandTarget {
  /** The branch the session belongs to — the argument `entire` resumes by. */
  branch: string;
  /**
   * The session being resumed. Optional and unused in the command text (resume
   * is branch-scoped in `entire`), but accepted so callers can pass the full
   * selection context and so the signature stays stable if entire later grows a
   * session-scoped resume.
   */
  session?: Session;
}

/**
 * Quote a token for safe pasting into a POSIX shell. Bare word if it only
 * contains characters that are always literal (git-legal branch chars plus a
 * few safe punctuation marks); otherwise wrap in single quotes with embedded
 * single quotes escaped as `'\''`.
 */
function shellQuote(token: string): string {
  if (/^[A-Za-z0-9._/@+=:-]+$/.test(token)) {
    return token;
  }
  return `'${token.replace(/'/g, "'\\''")}'`;
}

/**
 * Build the `entire session resume <branch>` command for a target. Read-only:
 * it neither runs nor writes anything, it only returns the command text.
 */
export function buildResumeCommand(target: ResumeCommandTarget): string {
  return `entire session resume ${shellQuote(target.branch)}`;
}
