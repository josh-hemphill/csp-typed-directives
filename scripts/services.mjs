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
	const paths = service
		.getProgram()
		.getSourceFiles()
		.map((item) => item.fileName);
	const display = ts.displayPartsToString;
	return {
		paths,
		diagnostics() {
			return [...service.getSyntacticDiagnostics(file), ...service.getSemanticDiagnostics(file)].map(
				({ code, start, length, messageText }) => ({
					code,
					start,
					length,
					message: ts.flattenDiagnosticMessageText(messageText, '\n'),
				}),
			);
		},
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
		stdio: ['pipe', 'pipe', 'pipe'],
	});
	let stderr = '';
	proc.stderr.setEncoding('utf8').on('data', (chunk) => {
		stderr += chunk;
	});
	const exited = new Promise((resolveExit) =>
		proc.once('close', (code, signal) => resolveExit({ code, signal })),
	);
	const rpc = createMessageConnection(
		new StreamMessageReader(proc.stdout),
		new StreamMessageWriter(proc.stdin),
	);
	rpc.listen();
	const uri = pathToFileURL(file).href;
	const rootUri = pathToFileURL(cwd).href;
	const request = (method, params) => rpc.sendRequest(method, params);
	const close = async () => {
		const timer = setTimeout(() => proc.kill(), 10000);
		try {
			await rpc.sendRequest('shutdown');
			await rpc.sendNotification('exit');
			const { code, signal } = await exited;
			// TS 7.1.2 reports cancellation even after acknowledging shutdown.
			// Only accept this exact exit after all editor requests and shutdown succeeded.
			if (code === 1 && !signal && stderr.trim() === 'context canceled') {
				console.log('TS7 acknowledged shutdown, then exited 1: context canceled');
			} else if (code !== 0 || signal || stderr.trim()) {
				throw Error('Unexpected language server exit: ' + JSON.stringify({ code, signal, stderr }));
			}
		} finally {
			clearTimeout(timer);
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
					diagnostic: {},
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
			async diagnostics() {
				return (await request('textDocument/diagnostic', { textDocument: { uri } })).items;
			},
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
