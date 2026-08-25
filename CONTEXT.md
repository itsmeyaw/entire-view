# Context

Glossary of domain terms for **entire-view**, a local, real-time visualization
tool for the [`entire`](./entire-cli) framework. Run as `entire-view` inside a
git repository; it starts a local web server that visualizes that project's git
and `entire` data as it changes.

This file is a glossary only -- no implementation details.

entire-view is **read-only** with respect to git and `entire` state: it never
mutates sessions, checkpoints, commits, branches, or history. It may offer
non-mutating conveniences such as copying identifiers or resume commands,
opening a file in an editor, and exporting recorded session data.

## Terms

### Project
The single body of work being inspected. One project maps to exactly one local
git repository: the repository in which `entire-view` is running. Project is the
product-facing term; Repository is used when the git boundary matters.

### Repository
The local git repository backing the Project. It supplies commits, branches,
worktrees, contributors, changed files, and the versioned `entire` data stored
alongside git history.

### Commit
A git commit in the Repository. A commit may be ordinary human work or may land
one or more Checkpoints. Its SHA is its repository-wide identity.

### Checkpoint
A durable point-in-time boundary in recorded agent work. A Checkpoint may carry
Session Segments from multiple Sessions and may later be linked to a landing
Commit. Its checkpoint ID is its repository-wide identity.

A Checkpoint is presented as a relationship and timeline marker, not as a
top-level destination of its own.

### Landing Commit
The Commit that records one or more Checkpoints in git history. A Checkpoint may
temporarily have no Landing Commit while work is still live or uncommitted.

### Session
A complete logical interaction with an AI agent, identified by its session ID.
It includes the prompts, responses, tool calls, files touched, token usage, and
timestamps recorded over its lifetime. A Session can span multiple Checkpoints.

A Session is **live** while work is in flight and **committed** when one or more
of its Session Segments have been stored in Checkpoints. The same session ID
connects its live and committed forms.

### Session Segment
The checkpoint-scoped record of a Session. One Checkpoint may contain Session
Segments from multiple Sessions, and one Session may have a Session Segment in
multiple Checkpoints.

A Session Segment is not a complete Session. Segments without a session ID stay
separate and visibly degraded rather than being guessed together.

### Message
One recorded conversational item in a Session, such as a user prompt or an
assistant response. Messages retain their order within the canonical Session
transcript.

### Tool Call
A recorded agent action within a Session, including its tool name and any
available arguments or result. Tool Calls are timeline items related to the
Message or turn that caused them.

### Branch Context
The branch and worktree reachability attached to Commits, Checkpoints, and
Sessions. Branch Context supports filtering and explains where work occurred,
but it does not own or duplicate repository-wide entities.

### Attribution
The recorded share of a Commit or Session's changes written by an agent versus
a human, usually expressed as lines or a percentage.

### Trail
A branch-scoped collection of runner outputs such as a summary, risk assessment,
review findings, and security notes. A Trail is optional and is not part of the
primary Project, Commit, Checkpoint, and Session navigation model.

### Diagnostics
Read-only technical context about the Project's data quality and connection
state: repository and worktree paths, format versions, refresh status, and
warnings caused by partial or unfamiliar data. Diagnostics explain degradation
without replacing trustworthy content.
