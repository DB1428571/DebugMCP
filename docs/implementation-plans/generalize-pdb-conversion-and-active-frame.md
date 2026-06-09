# Implementation Plan: Generalize PDB Conversion + Pin Active Frame

Status: **Planned** (not yet implemented).
Author: Session 0713161a-a96f-4ddc-90be-abec872c361a (2026-05-11).
Validation case: `c:\3SQuery\sources\test\CalendarAnswer\WorkflowTests` → `CalendarAnswerWorkflowResponse_HighLevelScenarios_Mpw`.

This file captures two follow-ups to the v1.2.2 patch that added `R_*`
subfolder recursion in `ensurePortablePdbs`. Both follow-ups are
upstreamable and repo-agnostic.

---

## Context

The v1.2.2 patch fixed "No symbols loaded" for XAP plugin DLLs by
recursing one level into `R_*` subfolders, converting their Windows
MSF PDBs to portable BSJB PDBs in a shadow root, and adding each
populated subfolder to `symbolOptions.searchPaths`. It is validated
end-to-end (BP hit at `LssQueryRequestBuilderPlugin.cs:82` inside an
`Assembly.LoadFile`-isolated load context; REST request body extracted).

Two issues remain:

1. The `R_*` name filter and the depth-1 recursion are XAP-specific.
   Plugin frameworks elsewhere (Roslyn analyzers, MEF, Razor, Aspire,
   Orleans, IIS bin/, MSBuild custom tasks, NuGet `tools/`, …) put
   their DLLs in arbitrarily named subfolders. The current fix is
   "catch and miss."
2. After a BP hits, `get_variables_values` (and other read tools that
   don't accept an explicit `threadId`/`frameId`) silently picks "some
   thread" from the adapter's list. With async tests where multiple
   threads are paused (XAP fans out work across many plugin threads),
   this often returns locals from a thread parked at an unrelated
   `await`, not the thread that triggered the BP. Observed today:
   `currentLineContent` reported `LssQueryRequestBuilderPlugin.cs:82`
   while `get_variables_values` returned locals from
   `LssWorkflowRequestBuilder.Execute` on a different thread.

---

## Part 1 — Generalize PDB conversion (remove repo-specific heuristics)

### Principle

> Every assembly the test process loads is materialized somewhere
> under the test bin directory at build time (or under the .NET shared
> framework, which already ships portable PDBs). There is no scenario
> where the runtime loads an assembly from a path the build didn't
> produce.

So: recurse the entire bin and convert every `*.dll`+`*.pdb` pair that
needs it. No globs, no name patterns, no depth caps. Natural stoppers
already keep this cheap:

- 4-byte magic check skips already-portable PDBs in ~0.1 ms.
- Files without a sibling PDB are skipped instantly.
- `(size, mtime)` stamp cache means only changed-since-last-run files
  re-convert. First-run cost on a 3SQuery test bin: ~1010 PDBs ⇒
  ~10–15 s one-time. Subsequent runs: sub-second.

The only thing worth bounding is *failure*, not work — if Pdb2Pdb.exe
errors on >N PDBs we log a warning and stop trying that DLL, so a
broken toolchain doesn't loop.

### Algorithm

```text
walkAllDirs(binDir) → for each .dll with sibling .pdb in that dir:
  if pdb magic == 'BSJB'  → skip (already portable)
  if stamp file matches    → skip (cached)
  else                     → convert with Pdb2Pdb.exe into
                              shadowRoot/<relPath>/<basename>.pdb
                              and write stamp

return [shadowRoot, shadowRoot/<rel1>, shadowRoot/<rel2>, ...]
       (only directories where ≥1 portable PDB was produced or cached;
        ordered shallow-first so top-level wins ties)
```

The launch-config writer spreads this array into
`symbolOptions.searchPaths` (preserving current behavior for the
top-level dir).

### Code changes (in `src/debuggingExecutor.ts`)

Replace the current `processDir(binDir, shadowRoot)` + `R_*` loop
inside `ensurePortablePdbs` with:

```ts
const walkAndProcess = (srcRoot: string, dstRoot: string) => {
    const queue: { src: string; dst: string }[] = [{ src: srcRoot, dst: dstRoot }];
    while (queue.length > 0) {
        const { src, dst } = queue.shift()!;
        const stats = processDir(src, dst);
        // accumulate stats into totals
        if (stats.converted + stats.cached > 0) {
            populatedDirs.push(dst);
        }
        let entries: string[];
        try { entries = fs.readdirSync(src); } catch { continue; }
        for (const name of entries) {
            // Skip noise that never contains assemblies with PDBs:
            //   - dotted top-levels like ".vs", ".git"
            //   - "obj/" / "Intermediate/" inside bin (rare)
            // Don't skip by language code (cs/, de/, fr/) — they're
            // satellite resource dirs with .resources.dll and no PDBs;
            // processDir handles that case for free.
            if (name.startsWith('.')) continue;
            const childSrc = path.join(src, name);
            let isDir = false;
            try { isDir = fs.statSync(childSrc).isDirectory(); } catch { continue; }
            if (!isDir) continue;
            queue.push({ src: childSrc, dst: path.join(dst, name) });
        }
    }
};

walkAndProcess(binDir, shadowRoot);
```

### Optional hardening

- `maxFailedConversionsPerRun = 50` — if exceeded, log
  `[MSTest] Pdb2Pdb.exe failed on ${n} DLLs; symbols for those may be
  unavailable. Last error: ${lastErr}` and continue (still emit
  whatever did succeed).
- Add a `DEBUGMCP_PDB_SCAN_DISABLE_RECURSION` env var (escape hatch)
  that falls back to the current top-level-only behavior, for users
  who hit a corner case in the wild before we can patch it.

### Risks

- First-run latency on huge solutions (>5000 DLLs). Mitigation: stamp
  cache; logging shows progress; future enhancement is parallel
  invocation of Pdb2Pdb.exe via a worker pool (not needed for v1).
- Disk usage in `%TEMP%\debugmcp-portable-pdbs\<binKey>\`. Equivalent
  to bin's PDB total. Acceptable; can add a `prune` command later.

---

## Part 2 — Pin the active frame across all read APIs

### Why the bug happens (DAP-level)

1. BP hits → vsdbg issues all-threads-stop. Every managed thread
   pauses where it is.
2. The DAP `stopped` event carries a single `threadId` — the thread
   that triggered the stop.
3. `stackTrace`, `scopes`, `variables`, `evaluate` are all **per-frame**
   — they each require an explicit `frameId` obtained from a
   `stackTrace` request scoped to a specific `threadId`.
4. If the MCP wrapper doesn't thread the stopping `threadId` through
   to every subsequent call, the adapter defaults to "some thread"
   from its internal list — often the test-method thread parked at an
   `await`, not the BP-hitting thread.

### Fix

Introduce server-side `activeFrame` state and route every read API
through it.

```ts
interface ActiveFrame {
    threadId: number;
    frameId: number;          // top frame of threadId
    fileFullPath?: string;
    line?: number;
    currentLineContent?: string;
    frameName?: string;
}

class DebugSessionState {
    activeFrame?: ActiveFrame;
    pausedThreads: { threadId: number; topFrame: { file: string; line: number; function: string } }[] = [];
}
```

#### Wiring

1. **On DAP `stopped` event**: fetch `threads`, then for the
   `event.body.threadId` fetch `stackTrace(threadId, levels=1)` →
   populate `activeFrame` with `{threadId, frameId, file, line, fn}`.
   Also fetch top frames for ALL stopped threads into `pausedThreads`.

2. **On `continue_execution` returning at a new stop**: rebuild
   `activeFrame` from the new `stopped` event's `threadId`.

3. **Read APIs** (`get_variables_values`, `evaluate_expression`,
   `get_stack_trace`, `step_*`) accept optional
   `threadId?: number, frameId?: number`. Default both to
   `state.activeFrame.{threadId, frameId}`. Validate that
   `threadId ∈ pausedThreads`; reject early if not.

4. **State output**: surface `pausedThreads` in every state response so
   the caller can see all options. Mark the active one.

5. **New tool** `set_active_frame({threadId, frameId?})`: switches
   active thread; if `frameId` omitted, picks the top frame.
   Re-fetches `stackTrace` to populate file/line/fn.

#### Tool schema additions

```jsonc
// get_variables_values
{
  "threadId": { "type": "number", "description": "Optional. Defaults to active thread." },
  "frameId":  { "type": "number", "description": "Optional. Defaults to active frame." }
}

// evaluate_expression — same additions
// step_over / step_into / step_out — same additions

// New tool
"set_active_frame": {
  "threadId": { "type": "number", "description": "Required." },
  "frameId":  { "type": "number", "description": "Optional. Defaults to top frame of threadId." }
}
```

### Risks

- Multi-paused-thread state can be stale if the adapter resumes a
  thread out-of-band (rare with vsdbg's default all-stop mode, but
  possible with non-stop). Mitigation: on every read API call, do a
  lightweight `threads` request and refresh `pausedThreads` if it
  diverges.
- Backwards compatibility: existing callers that omit `threadId` keep
  working — the default is the active frame. Behavior changes only
  when the active frame and "whatever the adapter picked" differ, in
  which case the new behavior is the correct one.

---

## Validation plan

Re-run the existing case post-patch:

1. Clean restart of VS Code.
2. `add_breakpoint` at `LssQueryRequestBuilderPlugin.cs:82`.
3. `start_debugging` for `CalendarAnswerWorkflowResponse_HighLevelScenarios_Mpw`.
4. `continue_execution` until first hit.
5. `get_variables_values` — confirm locals belong to
   `LssQueryRequestBuilderPlugin.Execute`:
   `httpRequests`, `diagnostics`, `shouldFailInterceptor`,
   `lssConfiguration`, `serverToServerUrlConfiguration`, `input`, `useB2Path`.
6. `evaluate_expression` `this.GetType().FullName` →
   `SubstrateSearch.LssV2.Plugins.Request.LssQueryRequestBuilderPlugin`.
7. State output shows ≥2 entries in `pausedThreads`, with the BP
   thread flagged active.
8. `set_active_frame` to another paused thread → `get_variables_values`
   now returns *its* locals; switch back → original BP frame's locals
   return.

Also add a regression case for Part 1: a synthetic test bin layout
with a 3-level-deep subfolder containing a Windows PDB; verify
breakpoint binds without any extension config.

---

## Out of scope (parked for later)

- Parallel Pdb2Pdb.exe invocation via worker pool.
- Pruning command for the shadow cache.
- Surfacing per-DLL conversion failures back to the user via an MCP
  diagnostic tool.
- Honoring `*.deps.json` probing paths for *exotic* hosts that load
  assemblies from outside the test bin (e.g., GAC, custom resolver
  pointing into NuGet packages). The recursive walk already covers
  every normal case; this is only relevant if/when a user reports it.

---

## Commit shape

Land as two commits in `C:\DebugMCP`:

1. `pdb: generalize portable-PDB shadow to full recursive walk`
   - Replace `R_*` loop with `walkAndProcess`.
   - Add `maxFailedConversionsPerRun` guard.
   - Update `[MSTest]` log line.
2. `mcp: pin active frame across read APIs`
   - Add `ActiveFrame` and `pausedThreads` to session state.
   - Plumb `threadId`/`frameId` through every read tool.
   - New `set_active_frame` tool.
   - Surface `pausedThreads` in state output.

Both should compile clean with `npm run compile` and be deployed by
copying `out/` to the installed extension folder
`%USERPROFILE%\.vscode\extensions\xap-local.debugmcpextension-pdb2pdb-1.2.1\out\`.

---

## Files touched

- `C:\DebugMCP\src\debuggingExecutor.ts` — both parts.
- `C:\DebugMCP\src\mcpServer.ts` (or wherever tools are registered) —
  Part 2 tool-schema additions and `set_active_frame` registration.
- Bump `package.json` version to 1.2.3 / 1.3.0.
