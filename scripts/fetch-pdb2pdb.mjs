// Copyright (c) Microsoft Corporation.

// Provisions Pdb2Pdb.exe and its dependencies into bin/ by restoring the
// Microsoft.DiaSymReader.Pdb2Pdb NuGet package.
//
// The binary itself is intentionally NOT committed to source control (bin/ is
// gitignored). This script restores it on demand so a fresh clone works out of
// the box: it runs automatically on `npm install` (postinstall) and before
// packaging (vscode:prepublish).
//
// The pinned version is only published on the public dotnet-tools Azure DevOps
// feed, not nuget.org, so the feed URL below is fixed to that source.
//
// Pdb2Pdb.exe is a .NET Framework tool that only runs on Windows; on other
// platforms this script skips provisioning (the PDB-conversion feature is
// Windows-only anyway). Failures are non-fatal so they never break `npm install`.

import { createWriteStream, existsSync, mkdirSync, rmSync, cpSync } from 'node:fs';
import { get } from 'node:https';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

const PACKAGE_ID = 'microsoft.diasymreader.pdb2pdb';
const PACKAGE_VERSION = '1.1.0-beta2-19528-01';
// Public dotnet-tools flat2 feed (the pinned version is not on nuget.org).
const FEED_BASE = 'https://pkgs.dev.azure.com/dnceng/public/_packaging/dotnet-tools/nuget/v3/flat2';
const NUPKG_URL = `${FEED_BASE}/${PACKAGE_ID}/${PACKAGE_VERSION}/${PACKAGE_ID}.${PACKAGE_VERSION}.nupkg`;

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const binDir = join(repoRoot, 'bin');
const targetExe = join(binDir, 'Pdb2Pdb.exe');

const log = (msg) => console.log(`[fetch-pdb2pdb] ${msg}`);

function warnAndExitOk(msg) {
	console.warn(`[fetch-pdb2pdb] WARNING: ${msg}`);
	console.warn(`[fetch-pdb2pdb] The PDB-conversion feature will be unavailable until Pdb2Pdb.exe is present in bin/.`);
	console.warn(`[fetch-pdb2pdb] You can retry with: npm run fetch-pdb2pdb`);
	process.exit(0);
}

function download(url, destFile, redirectsLeft = 5) {
	return new Promise((resolve, reject) => {
		const req = get(url, (res) => {
			const status = res.statusCode ?? 0;
			if (status >= 300 && status < 400 && res.headers.location) {
				res.resume();
				if (redirectsLeft <= 0) {
					reject(new Error('Too many redirects'));
					return;
				}
				const next = new URL(res.headers.location, url).toString();
				resolve(download(next, destFile, redirectsLeft - 1));
				return;
			}
			if (status !== 200) {
				res.resume();
				reject(new Error(`Unexpected HTTP status ${status} for ${url}`));
				return;
			}
			const out = createWriteStream(destFile);
			res.pipe(out);
			out.on('finish', () => out.close(() => resolve()));
			out.on('error', reject);
		});
		req.on('error', reject);
	});
}

async function main() {
	if (existsSync(targetExe)) {
		log('bin/Pdb2Pdb.exe already present; skipping.');
		return;
	}

	if (process.platform !== 'win32') {
		log(`Skipping on ${process.platform}: Pdb2Pdb.exe is a Windows-only tool.`);
		return;
	}

	const work = join(tmpdir(), `pdb2pdb-${process.pid}`);
	const nupkg = join(work, 'package.zip');
	const extracted = join(work, 'extracted');
	rmSync(work, { recursive: true, force: true });
	mkdirSync(work, { recursive: true });

	try {
		log(`Downloading ${PACKAGE_ID} ${PACKAGE_VERSION} ...`);
		await download(NUPKG_URL, nupkg);

		log('Extracting package ...');
		// Expand-Archive requires a .zip extension; the nupkg is a plain zip.
		execFileSync(
			'powershell.exe',
			[
				'-NoProfile',
				'-NonInteractive',
				'-Command',
				`Expand-Archive -LiteralPath '${nupkg}' -DestinationPath '${extracted}' -Force`,
			],
			{ stdio: 'inherit' },
		);

		const toolsDir = join(extracted, 'tools');
		if (!existsSync(join(toolsDir, 'Pdb2Pdb.exe'))) {
			throw new Error('tools/Pdb2Pdb.exe not found in downloaded package');
		}

		mkdirSync(binDir, { recursive: true });
		cpSync(toolsDir, binDir, { recursive: true });

		log(`Provisioned Pdb2Pdb.exe into ${binDir}`);
	} catch (err) {
		warnAndExitOk(err instanceof Error ? err.message : String(err));
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

main().catch((err) => warnAndExitOk(err instanceof Error ? err.message : String(err)));
