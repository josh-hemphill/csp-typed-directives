import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node.js';

const require = createRequire(import.meta.url);

export function legacy(pkg, cwd, file, config) {
	const ts = require(pkg);
	const { options, errors } = ts.convertCompilerOptionsFromJson(config, cwd);
	if (errors.length) throw Error(JSON.stringify(errors));
	const service = ts.createLanguageService({
		...ts.sys,
		useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
		getCurrentDirectory: () => cwd,
		getCompilationSettings: () => options,
		getScriptFileNames: () => [file],
		getScriptVersion: () => '1',
		getScriptSnapshot: (path) => {
			const source = ts.sys.readFile(path);
			return source === undefined ? undefined : ts.ScriptSnapshot.fromString(source);
		},
		getDefaultLibFileName: ts.getDefaultLibFilePath,
	});
	const diagnostics = service
		.getProgram()
		.getSourceFiles()
		.map((item) => item.fileName);
	const display = ts.displayPartsToString;
	return {
		paths: diagnostics,
		completion(pos) {
			return (
				service
					.getCompletionsAtPosition(file, pos, {})
					?.entries.map((e) => e.name)
					.sort() ?? []
			);
		},
		detail(pos, name) {
			const d = service.getCompletionEntryDetails(file, pos, name, {}, undefined, {}, undefined);
			return d && [display(d.displayParts), display(d.documentation), d.kindModifiers, d.tags];
		},
		hover(pos) {
			const d = service.getQuickInfoAtPosition(file, pos);
			return d && [display(d.displayParts), display(d.documentation), d.tags];
		},
		signature(pos) {
			return service
				.getSignatureHelpItems(file, pos, undefined)
				?.items.map(
					(i) =>
						display(i.prefixDisplayParts) +
						i.parameters.map((p) => display(p.displayParts)).join(', ') +
						display(i.suffixDisplayParts),
				);
		},
		close: () => service.dispose(),
	};
}

// TypeScript 7 supplies editor features through its native language server.
export async function native(cwd, file, text) {
	const proc = spawn(process.execPath, [resolve('node_modules/ts-current/bin/tsc'), '--lsp', '--stdio'], {
		cwd,
		stdio: ['pipe', 'pipe', 'inherit'],
	});
	const rpc = createMessageConnection(
		new StreamMessageReader(proc.stdout),
		new StreamMessageWriter(proc.stdin),
	);
	rpc.listen();
	const uri = pathToFileURL(file).href;
	const rootUri = pathToFileURL(cwd).href;
	const request = (method, params) => rpc.sendRequest(method, params);
	const close = async () => {
		try {
			await rpc.sendRequest('shutdown');
			await rpc.sendNotification('exit');
		} finally {
			rpc.dispose();
			proc.stdin.end();
		}
	};
	try {
		await request('initialize', {
			processId: process.pid,
			rootUri,
			workspaceFolders: [{ uri: rootUri, name: 'fixture' }],
			capabilities: {
				textDocument: {
					completion: {
						completionItem: { resolveSupport: { properties: ['documentation', 'detail'] } },
					},
				},
			},
		});
		await rpc.sendNotification('initialized', {});
		await rpc.sendNotification('textDocument/didOpen', {
			textDocument: { uri, languageId: 'typescript', version: 1, text },
		});
		const query = (method, pos) => {
			const lines = text.slice(0, pos).split('\n');
			return request('textDocument/' + method, {
				textDocument: { uri },
				position: { line: lines.length - 1, character: lines.at(-1).length },
			});
		};
		const items = async (pos) => {
			const r = await query('completion', pos);
			return r?.items ?? r ?? [];
		};
		const definitions = await query('definition', text.indexOf('csp-typed-directives') + 1);
		return {
			paths: (definitions ?? []).map((d) => d.uri ?? d.targetUri),
			async completion(pos) {
				return (await items(pos)).map((i) => i.label).sort();
			},
			async detail(pos, name) {
				const item = (await items(pos)).find((i) => i.label === name);
				if (!item) return undefined;
				const d = item.data ? await request('completionItem/resolve', item) : item;
				return [d.detail, d.documentation, d.deprecated, d.tags];
			},
			async hover(pos) {
				return (await query('hover', pos))?.contents;
			},
			async signature(pos) {
				return (await query('signatureHelp', pos))?.signatures.map((s) => s.label);
			},
			close,
		};
	} catch (e) {
		proc.kill();
		throw e;
	}
}
