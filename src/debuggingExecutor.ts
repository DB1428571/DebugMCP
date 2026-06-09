// Copyright (c) Microsoft Corporation.

import * as vscode from 'vscode';
import { DebugState, StackFrame } from './debugState';
import { logger } from './utils/logger';

/**
 * Interface for debugging execution operations
 */
export interface IDebuggingExecutor {
    startDebugging(workingDirectory: string, config: vscode.DebugConfiguration): Promise<boolean>;
    stopDebugging(session?: vscode.DebugSession): Promise<void>;
    stepOver(): Promise<void>;
    stepInto(): Promise<void>;
    stepOut(): Promise<void>;
    continue(): Promise<void>;
    restart(): Promise<void>;
    addBreakpoint(uri: vscode.Uri, line: number): Promise<void>;
    removeBreakpoint(uri: vscode.Uri, line: number): Promise<void>;
    getCurrentDebugState(numNextLines: number): Promise<DebugState>;
    getVariables(frameId: number, scope?: 'local' | 'global' | 'all'): Promise<any>;
    evaluateExpression(expression: string, frameId: number): Promise<any>;
    getBreakpoints(): readonly vscode.Breakpoint[];
    clearAllBreakpoints(): void;
    hasActiveSession(): Promise<boolean>;
    getActiveSession(): vscode.DebugSession | undefined;
    launchVSTestAndAttach(
        vstestPath: string,
        testDllPath: string,
        testFilter: string,
        workingDirectory: string,
        timeoutSeconds: number
    ): Promise<boolean>;
}

/**
 * Responsible for executing VS Code debugging commands and managing debug sessions
 */
export class DebuggingExecutor implements IDebuggingExecutor {

    /**
     * Start a debugging session
     */
    public async startDebugging(
        workingDirectory: string, 
        config: vscode.DebugConfiguration
    ): Promise<boolean> {
        try {
            const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(workingDirectory));
            return await vscode.debug.startDebugging(workspaceFolder, config);
        } catch (error) {
            throw new Error(`Failed to start debugging: ${error}`);
        }
    }

    /**
     * Stop the debugging session
     */
    public async stopDebugging(session?: vscode.DebugSession): Promise<void> {
        try {
            const activeSession = session || vscode.debug.activeDebugSession;
            if (activeSession) {
                await vscode.debug.stopDebugging(activeSession);
            }
        } catch (error) {
            throw new Error(`Failed to stop debugging: ${error}`);
        }
    }

    /**
     * Execute step over command
     */
    public async stepOver(): Promise<void> {
        try {
            await vscode.commands.executeCommand('workbench.action.debug.stepOver');
        } catch (error) {
            throw new Error(`Failed to step over: ${error}`);
        }
    }

    /**
     * Execute step into command
     */
    public async stepInto(): Promise<void> {
        try {
            await vscode.commands.executeCommand('workbench.action.debug.stepInto');
        } catch (error) {
            throw new Error(`Failed to step into: ${error}`);
        }
    }

    /**
     * Execute step out command
     */
    public async stepOut(): Promise<void> {
        try {
            await vscode.commands.executeCommand('workbench.action.debug.stepOut');
        } catch (error) {
            throw new Error(`Failed to step out: ${error}`);
        }
    }

    /**
     * Execute continue command
     */
    public async continue(): Promise<void> {
        try {
            await vscode.commands.executeCommand('workbench.action.debug.continue');
        } catch (error) {
            throw new Error(`Failed to continue: ${error}`);
        }
    }

    /**
     * Execute restart command
     */
    public async restart(): Promise<void> {
        try {
            await vscode.commands.executeCommand('workbench.action.debug.restart');
        } catch (error) {
            throw new Error(`Failed to restart: ${error}`);
        }
    }

    /**
     * Add a breakpoint at specified location
     */
    public async addBreakpoint(uri: vscode.Uri, line: number): Promise<void> {
        try {
            const breakpoint = new vscode.SourceBreakpoint(
                new vscode.Location(uri, new vscode.Position(line - 1, 0))
            );
            vscode.debug.addBreakpoints([breakpoint]);
        } catch (error) {
            throw new Error(`Failed to add breakpoint: ${error}`);
        }
    }

    /**
     * Remove a breakpoint from specified location
     */
    public async removeBreakpoint(uri: vscode.Uri, line: number): Promise<void> {
        try {
            const breakpoints = vscode.debug.breakpoints.filter(bp => {
                if (bp instanceof vscode.SourceBreakpoint) {
                    return bp.location.uri.toString() === uri.toString() && 
                           bp.location.range.start.line === line - 1;
                }
                return false;
            });
            
            if (breakpoints.length > 0) {
                vscode.debug.removeBreakpoints(breakpoints);
            }
        } catch (error) {
            throw new Error(`Failed to remove breakpoint: ${error}`);
        }
    }

    /**
     * Get current debugging state
     */
    public async getCurrentDebugState(numNextLines: number = 3): Promise<DebugState> {
        const state = new DebugState();
        
        try {
            const activeSession = vscode.debug.activeDebugSession;
            if (activeSession) {
                state.sessionActive = true;
                state.updateConfigurationName(activeSession.configuration.name ?? null);
                
                const activeStackItem = vscode.debug.activeStackItem;
                if (activeStackItem && 'frameId' in activeStackItem) {
                    state.updateContext(activeStackItem.frameId, activeStackItem.threadId);
                    
                    // Extract frame name from stack frame
                    await this.extractFrameName(activeSession, activeStackItem.frameId, state);
                    
                    // Get the active editor
                    const activeEditor = vscode.window.activeTextEditor;
                    if (activeEditor) {
                        const fileName = activeEditor.document.fileName.split(/[/\\]/).pop() || '';
                        const currentLine = activeEditor.selection.active.line + 1; // 1-based line number
                        const currentLineContent = activeEditor.document.lineAt(activeEditor.selection.active.line).text.trim();
                        
                        // Get next non-empty lines
                        const nextLines = [];
                        let lineOffset = 1;
                        while (nextLines.length < numNextLines && 
                               activeEditor.selection.active.line + lineOffset < activeEditor.document.lineCount) {
                            const lineText = activeEditor.document.lineAt(activeEditor.selection.active.line + lineOffset).text.trim();
                            if (lineText.length > 0) {
                                nextLines.push(lineText);
                            }
                            lineOffset++;
                        }
                        
                        state.updateLocation(
                            activeEditor.document.fileName,
                            fileName,
                            currentLine,
                            currentLineContent,
                            nextLines
                        );
                    }
                }
            }
        } catch (error) {
            console.log('Unable to get debug state:', error);
        }
        
        // Populate breakpoints as compact "fileName:line" strings
        const breakpoints = vscode.debug.breakpoints;
        const formattedBreakpoints = breakpoints
            .filter((bp): bp is vscode.SourceBreakpoint => bp instanceof vscode.SourceBreakpoint)
            .map(bp => {
                const fileName = bp.location.uri.fsPath.split(/[/\\]/).pop() || 'unknown';
                const line = bp.location.range.start.line + 1;
                return `${fileName}:${line}`;
            });
        state.updateBreakpoints(formattedBreakpoints);

        return state;
    }

    /**
     * Extract frame name and stack trace from the current debug session
     */
    private async extractFrameName(session: vscode.DebugSession, frameId: number, state: DebugState): Promise<void> {
        try {
            // Get full stack trace (up to 50 frames)
            const stackTraceResponse = await session.customRequest('stackTrace', {
                threadId: state.threadId,
                startFrame: 0,
                levels: 50
            });

            if (stackTraceResponse?.stackFrames && stackTraceResponse.stackFrames.length > 0) {
                // Extract frame name from current frame
                const currentFrame = stackTraceResponse.stackFrames[0];
                state.updateFrameName(currentFrame.name || null);

                // Build stack trace array
                const stackTrace: StackFrame[] = stackTraceResponse.stackFrames.map((frame: any) => ({
                    name: frame.name || 'unknown',
                    source: frame.source?.path || frame.source?.name || undefined,
                    line: frame.line || undefined,
                    column: frame.column || undefined,
                }));

                state.updateStackTrace(stackTrace);
            }
        } catch (error) {
            console.log('Unable to extract stack info:', error);
            // Set empty values on error
            state.updateFrameName(null);
            state.updateStackTrace([]);
        }
    }

    /**
     * Get variables from the current debug context
     */
    public async getVariables(frameId: number, scope?: 'local' | 'global' | 'all'): Promise<any> {
        try {
            const activeSession = vscode.debug.activeDebugSession;
            if (!activeSession) {
                throw new Error('No active debug session');
            }

            const response = await activeSession.customRequest('scopes', { frameId });
            
            if (!response || !response.scopes || response.scopes.length === 0) {
                return { scopes: [] };
            }

            const filteredScopes = response.scopes.filter((scopeItem: any) => {
                if (scope === 'all') {return true;}
                const scopeName = scopeItem.name.toLowerCase();
                if (scope === 'local') {return scopeName.includes('local');}
                if (scope === 'global') {return scopeName.includes('global');}
                return true;
            });

            // Get variables for each scope
            for (const scopeItem of filteredScopes) {
                try {
                    const variablesResponse = await activeSession.customRequest('variables', {
                        variablesReference: scopeItem.variablesReference
                    });
                    scopeItem.variables = variablesResponse.variables || [];
                } catch (scopeError) {
                    scopeItem.variables = [];
                    scopeItem.error = scopeError;
                }
            }

            return { scopes: filteredScopes };
        } catch (error) {
            throw new Error(`Failed to get variables: ${error}`);
        }
    }

    /**
     * Evaluate an expression in the current debug context
     */
    public async evaluateExpression(expression: string, frameId: number): Promise<any> {
        try {
            const activeSession = vscode.debug.activeDebugSession;
            if (!activeSession) {
                throw new Error('No active debug session');
            }

            const response = await activeSession.customRequest('evaluate', {
                expression: expression,
                frameId: frameId,
                context: 'repl'
            });

            return response;
        } catch (error) {
            throw new Error(`Failed to evaluate expression: ${error}`);
        }
    }


    /**
     * Get all active breakpoints
     */
    public getBreakpoints(): readonly vscode.Breakpoint[] {
        return vscode.debug.breakpoints;
    }

    /**
     * Clear all breakpoints
     */
    public clearAllBreakpoints(): void {
        const breakpoints = vscode.debug.breakpoints;
        if (breakpoints.length > 0) {
            vscode.debug.removeBreakpoints(breakpoints);
        }
    }

    /**
     * Check if there's an active debug session that is ready for debugging operations
     */
    public async hasActiveSession(): Promise<boolean> {
        return vscode.debug.activeDebugSession !== undefined;
    }

    /**
     * Get the active debug session
     */
    public getActiveSession(): vscode.DebugSession | undefined {
        return vscode.debug.activeDebugSession;
    }

    /**
     * VS Code's coreclr debugger (vsdbg) only reads portable PDBs. Many .NET
     * builds (including MSBuild's classic Debug profile and XAP/QuickBuild
     * pipelines) still emit legacy Windows PDBs sitting next to the DLLs.
     *
     * To make breakpoints bind in test code AND in any plugin/library code
     * reached during the test, we convert every Windows PDB found in the test
     * DLL's bin folder into a portable PDB stored in a per-bin shadow folder,
     * then add that folder to `symbolOptions.searchPaths`. vsdbg will reject
     * the sibling Windows PDB as incompatible and fall back to the portable
     * one we placed in the searchPath; MVID matching keeps everything pinned.
     *
     * Returns the list of shadow folders populated with portable PDBs on
     * success (top-level dir first, then any mirrored plugin subfolders),
     * or an empty array if no conversion was needed or possible (e.g.
     * Pdb2Pdb.exe not found, or all PDBs are already portable).
     *
     * Plugin subfolders matching the XAP convention `R_*` (e.g. produced
     * for assemblies loaded via Assembly.LoadFile into per-file
     * AssemblyLoadContexts) are also processed one level deep, with their
     * structure mirrored inside the shadow root so vsdbg can find the
     * matching portable PDB regardless of which subfolder the runtime
     * loaded the DLL from.
     */
    private ensurePortablePdbs(testDllPath: string): string[] {
        try {
            const path = require('path');
            const fs = require('fs');
            const os = require('os');
            const crypto = require('crypto');
            const { spawnSync } = require('child_process');

            const pdb2pdb = this.resolvePdb2PdbExe();
            if (!pdb2pdb) {
                logger.info('[MSTest] Pdb2Pdb.exe not found; skipping Windows->portable PDB conversion. ' +
                    'Set DEBUGMCP_PDB2PDB_PATH or place Pdb2Pdb.exe under <extension>/bin/.');
                return [];
            }

            const binDir = path.dirname(testDllPath);
            if (!fs.existsSync(binDir)) {
                return [];
            }

            // Per-bin shadow dir keyed by absolute bin path hash so different
            // test projects (or rebuilds in different locations) don't collide.
            const binKey = crypto.createHash('sha1').update(binDir.toLowerCase()).digest('hex').substring(0, 16);
            const shadowRoot = path.join(os.tmpdir(), 'debugmcp-portable-pdbs', binKey);
            fs.mkdirSync(shadowRoot, { recursive: true });

            // Inner helper: scan one source dir for *.dll, convert any
            // Windows-format PDB next to it into a portable PDB in dstDir.
            // Returns a stats tuple {converted, cached, skipped, failed}.
            const processDir = (srcDir: string, dstDir: string) => {
                const stats = { converted: 0, cached: 0, skipped: 0, failed: 0 };
                let entries: string[];
                try {
                    entries = fs.readdirSync(srcDir);
                } catch {
                    return stats;
                }
                const dlls = entries.filter((f: string) => f.toLowerCase().endsWith('.dll'));
                if (dlls.length === 0) { return stats; }
                fs.mkdirSync(dstDir, { recursive: true });

                for (const dllName of dlls) {
                    const dllPath = path.join(srcDir, dllName);
                    const pdbPath = dllPath.replace(/\.dll$/i, '.pdb');
                    if (!fs.existsSync(pdbPath)) { stats.skipped++; continue; }

                    // Skip already-portable PDBs (magic 'BSJB').
                    let pdbMagic: Buffer;
                    try {
                        const fd = fs.openSync(pdbPath, 'r');
                        pdbMagic = Buffer.alloc(4);
                        fs.readSync(fd, pdbMagic, 0, 4, 0);
                        fs.closeSync(fd);
                    } catch {
                        stats.skipped++; continue;
                    }
                    if (pdbMagic[0] === 0x42 && pdbMagic[1] === 0x53 && pdbMagic[2] === 0x4A && pdbMagic[3] === 0x42) {
                        stats.skipped++; continue;
                    }

                    const outPdb = path.join(dstDir, path.basename(pdbPath));
                    const stampPath = outPdb + '.stamp';
                    const dllStat = fs.statSync(dllPath);
                    const stampValue = `${dllStat.size}|${dllStat.mtimeMs}`;

                    // Cache hit: stamp matches and converted file still exists.
                    if (fs.existsSync(outPdb) && fs.existsSync(stampPath)) {
                        try {
                            const prev = fs.readFileSync(stampPath, 'utf8');
                            if (prev === stampValue) { stats.cached++; continue; }
                        } catch { /* fall through to reconvert */ }
                    }

                    const res = spawnSync(pdb2pdb, [dllPath, '/pdb', pdbPath, '/out', outPdb], {
                        encoding: 'utf8',
                        windowsHide: true
                    });
                    if (res.status === 0 && fs.existsSync(outPdb)) {
                        // Verify magic
                        const verifyFd = fs.openSync(outPdb, 'r');
                        const verifyBuf = Buffer.alloc(4);
                        fs.readSync(verifyFd, verifyBuf, 0, 4, 0);
                        fs.closeSync(verifyFd);
                        if (verifyBuf[0] === 0x42 && verifyBuf[1] === 0x53 && verifyBuf[2] === 0x4A && verifyBuf[3] === 0x42) {
                            fs.writeFileSync(stampPath, stampValue, 'utf8');
                            stats.converted++;
                        } else {
                            stats.failed++;
                        }
                    } else {
                        stats.failed++;
                    }
                }
                return stats;
            };

            const populatedDirs: string[] = [];
            const totals = { converted: 0, cached: 0, skipped: 0, failed: 0 };

            // Top-level: testDllDir → shadowRoot
            const topStats = processDir(binDir, shadowRoot);
            totals.converted += topStats.converted;
            totals.cached += topStats.cached;
            totals.skipped += topStats.skipped;
            totals.failed += topStats.failed;
            if (topStats.converted + topStats.cached > 0) {
                populatedDirs.push(shadowRoot);
            }

            // XAP plugin subfolders: <binDir>\R_* → <shadowRoot>\R_*
            // These hold DLLs loaded via Assembly.LoadFile() into per-file
            // AssemblyLoadContexts; vsdbg won't find their PDBs unless each
            // subfolder is on the symbol search path (and the PDB is
            // portable). One-level deep only — sufficient for known XAP
            // layouts and bounded for runtime.
            let subdirEntries: string[];
            try {
                subdirEntries = fs.readdirSync(binDir);
            } catch {
                subdirEntries = [];
            }
            for (const name of subdirEntries) {
                if (!name.startsWith('R_')) { continue; }
                const srcSub = path.join(binDir, name);
                try {
                    if (!fs.statSync(srcSub).isDirectory()) { continue; }
                } catch { continue; }
                const dstSub = path.join(shadowRoot, name);
                const subStats = processDir(srcSub, dstSub);
                totals.converted += subStats.converted;
                totals.cached += subStats.cached;
                totals.skipped += subStats.skipped;
                totals.failed += subStats.failed;
                if (subStats.converted + subStats.cached > 0) {
                    populatedDirs.push(dstSub);
                }
            }

            logger.info(`[MSTest] Portable PDB shadow: root=${shadowRoot} dirs=${populatedDirs.length} ` +
                `converted=${totals.converted} cached=${totals.cached} skipped=${totals.skipped} failed=${totals.failed}`);
            return populatedDirs;
        } catch (err) {
            logger.info(`[MSTest] ensurePortablePdbs failed: ${err}`);
            return [];
        }
    }

    /**
     * Resolve the path to Pdb2Pdb.exe. Priority:
     *   1. DEBUGMCP_PDB2PDB_PATH env var (absolute path).
     *   2. <extension>/bin/Pdb2Pdb.exe (bundled).
     *   3. Common NuGet cache locations.
     */
    private resolvePdb2PdbExe(): string | undefined {
        const path = require('path');
        const fs = require('fs');

        const fromEnv = process.env.DEBUGMCP_PDB2PDB_PATH;
        if (fromEnv && fs.existsSync(fromEnv)) {
            return fromEnv;
        }

        // Walk up from this module dir looking for <extension>/bin/Pdb2Pdb.exe
        try {
            let cur = __dirname;
            for (let i = 0; i < 5; i++) {
                const candidate = path.join(cur, 'bin', 'Pdb2Pdb.exe');
                if (fs.existsSync(candidate)) { return candidate; }
                const parent = path.dirname(cur);
                if (parent === cur) { break; }
                cur = parent;
            }
        } catch { /* ignore */ }

        return undefined;
    }

    /**
     * Inspect the test DLL's PDB for embedded source paths and infer a
     * sourceFileMap that maps build-sandbox paths (e.g. F:\dbs\el\<hash>\sources\...)
     * to the live workspace path (e.g. C:\3SQuery\sources\...).
     *
     * The C# debug adapter requires this when PDBs were produced in a build
     * sandbox whose paths don't exist on the developer machine; otherwise
     * source-line breakpoints can't bind.
     */
    private buildSourceFileMap(testDllPath: string, workingDirectory: string): Record<string, string> {
        const map: Record<string, string> = {};
        try {
            const path = require('path');
            const fs = require('fs');
            const pdbPath = testDllPath.replace(/\.dll$/i, '.pdb');
            if (!fs.existsSync(pdbPath)) {
                return map;
            }
            const buf = fs.readFileSync(pdbPath);
            const text = buf.toString('utf8');

            // Extract candidate Windows-style absolute file paths to .cs files.
            const pathRegex = /[A-Za-z]:\\[^\x00-\x1f"<>|*?]{5,400}\.cs/g;
            const matches = new Set<string>();
            let m: RegExpExecArray | null;
            while ((m = pathRegex.exec(text)) !== null) {
                matches.add(m[0]);
            }

            // Determine workspace root. Prefer first workspace folder, else walk
            // up from working directory until a recognizable root is found.
            const folders = vscode.workspace.workspaceFolders;
            let workspaceRoot: string | undefined =
                folders && folders.length > 0 ? folders[0].uri.fsPath : undefined;
            if (!workspaceRoot) {
                workspaceRoot = workingDirectory;
            }

            // For each PDB path, try to find a matching file under workspaceRoot
            // by stripping prefixes. We look for the longest common suffix that
            // exists on disk under workspaceRoot.
            for (const pdbFile of matches) {
                const segments = pdbFile.split(/[\\/]/);
                // Try suffixes of decreasing length to find a real file under workspaceRoot
                for (let start = 0; start < segments.length - 1; start++) {
                    const suffix = segments.slice(start).join(path.sep);
                    const candidate = path.join(workspaceRoot, suffix);
                    if (fs.existsSync(candidate)) {
                        // Found a match. The build prefix is segments[0..start-1]
                        // joined; the workspace prefix is workspaceRoot.
                        const buildPrefix = segments.slice(0, start).join(path.sep);
                        if (buildPrefix) {
                            // Add prefix variants to handle case-insensitive PDB
                            // paths and trailing-separator differences expected by
                            // the C# debug adapter.
                            const variants = new Set<string>([
                                buildPrefix,
                                buildPrefix + path.sep,
                                buildPrefix.toLowerCase(),
                                buildPrefix.toLowerCase() + path.sep,
                                buildPrefix.toUpperCase(),
                            ]);
                            for (const v of variants) {
                                if (!map[v]) {
                                    map[v] = workspaceRoot;
                                }
                            }
                        }
                        break;
                    }
                }
                // Limit to first few unique mappings
                if (Object.keys(map).length >= 20) break;
            }
        } catch {
            // Best-effort; fall back to no mapping
        }
        return map;
    }

    /**
     * Launch vstest.console.exe with VSTEST_HOST_DEBUG=1, monitor the terminal output
     * for testhost PIDs, auto-skip the discovery testhost, and attach the debugger
     * to the execution testhost. This handles the full MSTest debugging lifecycle.
     */
    public async launchVSTestAndAttach(
        vstestPath: string,
        testDllPath: string,
        testFilter: string,
        workingDirectory: string,
        timeoutSeconds: number
    ): Promise<boolean> {
        const PID_PATTERN = /Process Id:\s*(\d+),\s*Name:\s*testhost/;

        // Create a write emitter to capture terminal output
        let outputBuffer = '';
        const writeEmitter = new vscode.EventEmitter<string>();

        // Launch vstest in a VS Code terminal
        // IMPORTANT: Do NOT set VSTEST_HOST_DEBUG as a terminal env var.
        // Instead, set it inline in the PowerShell command so we can control which
        // testhost gets the debugger attached. Setting it as env var causes both
        // discovery and execution testhosts to wait, creating a complex two-attach dance.
        const terminal = vscode.window.createTerminal({
            name: 'MSTest Debug',
            env: {
                'VSTEST_CONNECTION_TIMEOUT': String(timeoutSeconds + 120)
            },
            cwd: workingDirectory
        });
        terminal.show(true);

        // Send the vstest command — output will contain PID lines.
        //
        // Build the vstest filter argument. We use /TestCaseFilter rather than
        // /Tests because:
        //   * /Tests:<name> matches against each discovered test's *display name*,
        //     which for data-driven MSTest methods (e.g. [DataTestMethod],
        //     [DynamicData], [ITestDataSource]) is expanded at discovery time to
        //     something like "Foo (scenarioA - Variants: )". A caller invoking
        //     start_debugging with testName="Foo" never matches.
        //   * /TestCaseFilter:"FullyQualifiedName~Foo" does a substring match on
        //     the canonical FullyQualifiedName, which is the same for every row
        //     of a data-driven test ("MyNamespace.MyClass.Foo"), so a single
        //     filter spec catches every row.
        //
        // Behavior:
        //   * If the caller passes a dotted name (e.g. "Ns.Class.Method"), use
        //     `FullyQualifiedName=<exact>` for strict backward compatibility.
        //   * Otherwise use `FullyQualifiedName~<substring>`.
        //   * Empty filter omits the arg entirely (runs everything).
        //
        // Both `"` and `\` inside the filter value are escaped so that names
        // containing quotes don't break the surrounding PowerShell quoting.
        const escapeFilterValue = (s: string): string =>
            s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        let filterArg = '';
        if (testFilter) {
            const op = testFilter.includes('.') ? '=' : '~';
            filterArg = `/TestCaseFilter:"FullyQualifiedName${op}${escapeFilterValue(testFilter)}"`;
        }

        // We need to monitor a file for PIDs since VS Code terminal API doesn't expose stdout.
        // Strategy: redirect vstest output to a temp file AND the terminal via tee.
        // Set VSTEST_HOST_DEBUG=1 inline so it applies to child processes.
        const tempOutputFile = require('path').join(require('os').tmpdir(), `debugmcp_vstest_${Date.now()}.txt`);
        const teeCommand = `$env:VSTEST_HOST_DEBUG='1'; & "${vstestPath}" "${testDllPath}" ${filterArg} 2>&1 | Tee-Object -FilePath "${tempOutputFile}"; $env:VSTEST_HOST_DEBUG=$null`;
        terminal.sendText(teeCommand);

        logger.info(`[MSTest] Launched vstest: ${vstestPath} "${testDllPath}" ${filterArg}`);
        logger.info(`[MSTest] Output captured to: ${tempOutputFile}`);

        const fs = require('fs');

        // Helper: read temp file and extract all testhost PIDs
        const extractPids = (): number[] => {
            try {
                if (!fs.existsSync(tempOutputFile)) { return []; }
                const content = fs.readFileSync(tempOutputFile, 'utf8');
                const matches = [...content.matchAll(new RegExp(PID_PATTERN, 'g'))];
                // Each PID appears twice (once for "Process Id" line, once for "Waiting" line)
                // Deduplicate while preserving order
                const seen = new Set<number>();
                const pids: number[] = [];
                for (const m of matches) {
                    const pid = parseInt(m[1], 10);
                    if (!seen.has(pid)) {
                        seen.add(pid);
                        pids.push(pid);
                    }
                }
                return pids;
            } catch { return []; }
        };

        // Helper: check if a process is alive
        const isProcessAlive = (pid: number): boolean => {
            try {
                process.kill(pid, 0); // Signal 0 = just check existence
                return true;
            } catch { return false; }
        };

        // Phase 1: Wait for the discovery testhost PID
        logger.info('[MSTest] Phase 1: Waiting for discovery testhost...');
        let discoveryPid: number | null = null;
        const phase1Start = Date.now();
        while (Date.now() - phase1Start < timeoutSeconds * 1000) {
            const pids = extractPids();
            if (pids.length >= 1) {
                discoveryPid = pids[0];
                break;
            }
            await new Promise(r => setTimeout(r, 500));
        }

        if (discoveryPid === null) {
            terminal.dispose();
            throw new Error('[MSTest] Timed out waiting for discovery testhost. Is vstest.console.exe on PATH?');
        }
        logger.info(`[MSTest] Discovery testhost PID: ${discoveryPid}`);

        // Phase 2: Attach to discovery testhost using VS Code debug API to set
        // Debugger.IsAttached = true. Then stop the session which detaches cleanly.
        // The discovery testhost will complete test discovery and exit.
        logger.info('[MSTest] Phase 2: Attaching to discovery testhost to release it...');
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(workingDirectory));
        const discoveryConfig: vscode.DebugConfiguration = {
            type: 'coreclr',
            request: 'attach',
            name: 'DebugMCP MSTest Discovery (auto)',
            processId: String(discoveryPid),
            justMyCode: true,
            suppressJITOptimizations: false,
            logging: { moduleLoad: false }
        };

        // Save current breakpoints BEFORE attaching to discovery
        const savedBreakpoints = vscode.debug.breakpoints.filter(
            (bp): bp is vscode.SourceBreakpoint => bp instanceof vscode.SourceBreakpoint
        ).map(bp => ({
            uri: bp.location.uri,
            line: bp.location.range.start.line,
            enabled: bp.enabled,
            condition: bp.condition,
            hitCondition: bp.hitCondition,
            logMessage: bp.logMessage
        }));

        const discoveryAttached = await vscode.debug.startDebugging(workspaceFolder, discoveryConfig);
        if (discoveryAttached) {
            // Wait for attach to register, then stop session to detach
            await new Promise(r => setTimeout(r, 2000));
            const discoverySession = vscode.debug.activeDebugSession;
            if (discoverySession && discoverySession.configuration.name === 'DebugMCP MSTest Discovery (auto)') {
                await vscode.debug.stopDebugging(discoverySession);
            }
            logger.info('[MSTest] Discovery testhost released.');
        }

        // Wait for discovery to complete and execution testhost to spawn
        await new Promise(r => setTimeout(r, 3000));

        // Phase 3: Wait for the execution testhost PID. Some MSTest scenarios
        // (notably data-driven tests using [ITestDataSource] / [DataTestMethod])
        // run discovery + execution in the SAME testhost process — there is
        // never a second PID. In that case we fall back to the discovery PID
        // after a short wait, since the same process continues into execution
        // and is still alive (it was just released by Phase 2's light attach).
        logger.info('[MSTest] Phase 3: Waiting for execution testhost...');
        let executionPid: number | null = null;
        const phase3Start = Date.now();
        // Cap the wait for a separate execution testhost at 30s — empirically
        // a second testhost spawns within a couple of seconds if vstest is
        // going to spawn one at all. Anything longer means single-testhost.
        const phase3MaxMs = Math.min(timeoutSeconds * 1000, 30_000);
        while (Date.now() - phase3Start < phase3MaxMs) {
            const pids = extractPids();
            if (pids.length >= 2) {
                executionPid = pids[1]; // Second unique PID is the execution testhost
                break;
            }
            await new Promise(r => setTimeout(r, 500));
        }

        if (executionPid === null) {
            // Single-testhost case (e.g. data-driven MSTest). Verify the
            // discovery testhost is still alive, then reuse its PID.
            if (isProcessAlive(discoveryPid)) {
                logger.info(`[MSTest] No separate execution testhost spawned within ${phase3MaxMs}ms; ` +
                    `reusing discovery PID ${discoveryPid} as execution testhost (single-process MSTest run).`);
                executionPid = discoveryPid;
            } else {
                terminal.dispose();
                throw new Error('[MSTest] Timed out waiting for execution testhost (discovery PID also exited).');
            }
        }
        logger.info(`[MSTest] Execution testhost PID: ${executionPid}`);

        // Phase 4: Attach debugger to execution testhost — this is the real one
        logger.info('[MSTest] Phase 4: Attaching debugger to execution testhost...');
        
        // Determine the PDB directory from the test DLL path for symbol search
        const pathModule = require('path');
        const testDllDir = pathModule.dirname(testDllPath);

        // Auto-detect sourceFileMap by inspecting the PDB. Build systems like
        // QuickBuild compile in a sandbox (e.g. F:\dbs\el\<hash>\sources\...) so
        // PDBs embed sandbox paths that don't match the workspace. We scan the
        // PDB for a sandbox source path that has a counterpart under the
        // workspace root and infer the prefix mapping.
        const sourceFileMap = this.buildSourceFileMap(testDllPath, workingDirectory);
        if (Object.keys(sourceFileMap).length > 0) {
            for (const [from, to] of Object.entries(sourceFileMap)) {
                logger.info(`[MSTest] sourceFileMap: ${from} -> ${to}`);
            }
        }

        // Convert any Windows PDBs next to the test DLL (and its deps) into
        // portable PDBs in a shadow folder so VS Code's coreclr debugger can
        // load symbols for test code AND every plugin/library reached during
        // the test. The shadow folders are prepended to symbolOptions.searchPaths
        // so vsdbg picks the portable PDB over the incompatible sibling. One
        // entry is the top-level shadow root; additional entries mirror each
        // XAP `R_*` plugin subfolder (DLLs loaded via Assembly.LoadFile into
        // per-file AssemblyLoadContexts — vsdbg won't find their PDBs unless
        // the matching subfolder is on the symbol search path).
        const portablePdbShadows = this.ensurePortablePdbs(testDllPath);
        const symbolSearchPaths: string[] = [...portablePdbShadows, testDllDir];

        const executionConfig: vscode.DebugConfiguration = {
            type: 'coreclr',
            request: 'attach',
            name: 'DebugMCP MSTest',
            processId: String(executionPid),
            justMyCode: false,
            suppressJITOptimizations: true,
            requireExactSource: false,
            symbolOptions: {
                searchPaths: symbolSearchPaths,
                searchMicrosoftSymbolServer: false,
                searchNuGetOrgSymbolServer: false
            },
            sourceLinkOptions: {
                '*': { enabled: false }
            },
            sourceFileMap,
            logging: {
                moduleLoad: true,
                engineLogging: true
            }
        };

        const attached = await vscode.debug.startDebugging(
            workspaceFolder,
            executionConfig
        );

        if (!attached) {
            terminal.dispose();
            throw new Error(`[MSTest] Failed to attach debugger to execution testhost (PID ${executionPid}).`);
        }

        // After attaching, testhost pauses at its internal Debugger.Break() call
        // (in DebuggerBreakpoint.WaitForDebugger). We need to:
        // 1. Wait for that initial break to register
        // 2. Continue past it so testhost loads the test DLL
        // 3. THEN the user's breakpoints will bind and hit
        logger.info('[MSTest] Waiting for testhost initial Debugger.Break()...');
        
        // Wait for the initial break (stack item becomes available)
        await new Promise<void>(resolve => {
            const timeout = setTimeout(() => {
                logger.info('[MSTest] Timeout waiting for initial break, continuing anyway...');
                resolve();
            }, 10000);
            const disposable = vscode.debug.onDidChangeActiveStackItem(() => {
                disposable.dispose();
                clearTimeout(timeout);
                resolve();
            });
        });

        // Small delay to ensure the debug adapter is fully ready
        await new Promise(r => setTimeout(r, 1000));

        // Re-bind breakpoints before continuing — ensures they are registered
        // with the debug adapter so they bind when the test DLL loads
        const currentBreakpoints = vscode.debug.breakpoints.filter(
            (bp): bp is vscode.SourceBreakpoint => bp instanceof vscode.SourceBreakpoint
        );
        if (currentBreakpoints.length > 0) {
            logger.info(`[MSTest] Re-binding ${currentBreakpoints.length} breakpoint(s)...`);
            vscode.debug.removeBreakpoints(currentBreakpoints);
            await new Promise(r => setTimeout(r, 300));
            vscode.debug.addBreakpoints(currentBreakpoints);
            await new Promise(r => setTimeout(r, 300));
        }

        // Continue past testhost's Debugger.Break() — this causes testhost to
        // load the test DLL, at which point our breakpoints will bind
        logger.info('[MSTest] Continuing past initial Debugger.Break()...');
        await vscode.commands.executeCommand('workbench.action.debug.continue');

        logger.info('[MSTest] Execution testhost running. Waiting for user breakpoint hit or test completion...');
        
        // Now wait for either: (a) the user's breakpoint hits, or (b) the session ends
        const waitResult = await new Promise<'breakpoint' | 'ended' | 'timeout'>(resolve => {
            const timeout = setTimeout(() => resolve('timeout'), timeoutSeconds * 1000);
            
            const stopDisposable = vscode.debug.onDidChangeActiveStackItem(() => {
                // Active stack item changed means we hit the user's breakpoint
                stopDisposable.dispose();
                endDisposable.dispose();
                clearTimeout(timeout);
                resolve('breakpoint');
            });
            
            const endDisposable = vscode.debug.onDidTerminateDebugSession(session => {
                if (session.configuration.name === 'DebugMCP MSTest') {
                    stopDisposable.dispose();
                    endDisposable.dispose();
                    clearTimeout(timeout);
                    resolve('ended');
                }
            });
        });

        if (waitResult === 'breakpoint') {
            logger.info('[MSTest] Breakpoint hit! Debugger is paused.');
        } else if (waitResult === 'ended') {
            logger.info('[MSTest] Tests completed without hitting breakpoints.');
        } else {
            logger.info('[MSTest] Timed out waiting for breakpoint/completion.');
        }

        logger.info('[MSTest] Successfully attached to execution testhost. Breakpoints should bind.');

        // Clean up temp file after a delay (let tests finish)
        setTimeout(() => {
            try { fs.unlinkSync(tempOutputFile); } catch { /* ignore */ }
        }, 300000); // 5 minutes

        return true;
    }
}
