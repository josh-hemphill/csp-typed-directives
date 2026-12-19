import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { writeFileSync, readFileSync, copyFileSync, rmSync } from 'node:fs';
import { legacy, native } from './services.mjs';

const pkg = 'csp-typed-directives';
const wasm = 'wasm-unsafe-eval';
const speculation = 'inline-speculation-rules';
const scripts = ['script-src', 'default-src'];
const imports =
	"import { CspDirectives, DirectiveMap, DirectivesObj, ValidSource } from 'csp-typed-directives';\n";
const probes = {
	annotated: "const annotated: DirectivesObj = {'script-src': '|'};",
	algorithm:
		"for(const item of DirectiveMap.get('child-src')!.values) if(typeof item === 'object' && item.displayName === 'Crypto Nonce/Hash Source') item.compose?.({Algorithm:'|',Hash:'x'});",
	hoverCategory: "DirectiveMap.get('script-src')!.cate|gories;",
	hoverComposer:
		"for(const item of DirectiveMap.get('child-src')!.values) if(typeof item === 'object' && item.displayName === 'Hostname/URL Source') item.com|pose;",
	keys: 'const keys: DirectivesObj = { | };',
	map: "DirectiveMap.get('|');",
	indexed: "const indexed: DirectivesObj['script-src'] = '|';",
	constructorValue: "new CspDirectives({'script-src':'|'});",
	report: "new CspDirectives({}, [], {'script-src':['|']});",
	hover: "const policy: DirectivesObj = {}; policy['plugin-|types'];",
	signature: 'new CspDirectives(|);',
};
for (const key of [...scripts, 'script-src-elem', 'script-src-attr', 'img-src']) {
	probes[key] = "new CspDirectives({'" + key + "':'|'});";
	probes[key + '[]'] = "new CspDirectives({'" + key + "':['|']});";
}
for (const [id, name] of [
	['host', 'Hostname/URL Source'],
	['crypto', 'Crypto Nonce/Hash Source'],
]) {
	probes[id] =
		"for(const item of DirectiveMap.get('child-src')!.values) if(typeof item === 'object' && item.displayName === '" +
		name +
		"') item.compose?.({ | });";
}
const negatives = [
	"new CspDirectives({'img-src':'wasm-unsafe-eval'});",
	"new CspDirectives({'script-src-attr':'inline-speculation-rules'});",
	"new CspDirectives({'script-src-elem':'wasm-unsafe-eval'});",
	"new CspDirectives({'script-src':'bogus'});",
];
const text = imports + Object.values(probes).join('\n').replaceAll('|', '') + '\n' + negatives.join('\n');
const positions = {};
let offset = imports.length;
for (const [id, line] of Object.entries(probes)) {
	positions[id] = offset + line.indexOf('|');
	offset += line.length;
}

function contracts(map, candidate) {
	const record = (keys) => JSON.stringify(Object.fromEntries(keys.map((key) => [key, true])));
	const lines = [
		imports,
		"const valid: ValidSource[] = ['self','*','nonce-x','https://example.com'];",
		"const policy: DirectivesObj = {'img-src':valid,'trusted-types':'free','report-to':'free'};",
		'const keys: Record<keyof DirectivesObj, true> = ' + record(map.map(([key]) => key)) + ';',
		"type Category = NonNullable<ReturnType<typeof DirectiveMap.get>>['categories'][number];",
		'const categories: Record<Category,true> = ' + record(map.flatMap(([, cats]) => cats)) + ';',
		"// @ts-expect-error unknown directive\nnew CspDirectives({'speculation-rules':'self'});",
		"// @ts-expect-error invalid source\nconst bad: ValidSource = 'bogus';",
		"// @ts-expect-error invalid key\nDirectiveMap.get('bogus');",
	];
	for (const [key] of map) {
		if (['report-to', 'trusted-types'].includes(key)) continue;
		// Check unrestricted widening separately, even when both new keywords are valid.
		lines.push('// @ts-expect-error arbitrary source');
		lines.push("new CspDirectives({'" + key + "':'bogus'});");
		lines.push('// @ts-expect-error arbitrary array member');
		lines.push("new CspDirectives({'" + key + "':['bogus']});");
		for (const word of [wasm, speculation]) {
			const allowed = scripts.includes(key) || (key === 'script-src-elem' && word === speculation);
			for (const value of [JSON.stringify(word), JSON.stringify([word])]) {
				if (!candidate || !allowed) lines.push('// @ts-expect-error invalid context');
				lines.push("new CspDirectives({'" + key + "':" + value + '});');
			}
		}
	}
	return lines.join('\n');
}

async function inspect(consumer, pkgName, resolution, ext, candidate, save) {
	const { cwd, map } = consumer;
	const module = ['node', 'bundler'].includes(resolution) ? 'esnext' : resolution;
	const config = {
		module,
		moduleResolution: resolution,
		target: 'es2020',
		strict: true,
		noEmit: true,
		types: [],
	};
	const file = join(cwd, 'editor.' + ext);
	const check = join(cwd, 'check.' + ext);
	const dist = join(cwd, 'node_modules', pkg, 'dist');
	const cjs = ext === 'cts';
	if (!candidate) rmSync(join(dist, 'index.d.cts'), { force: true });
	writeFileSync(file, text);
	writeFileSync(check, contracts(map, candidate));
	const project = (files) =>
		writeFileSync(join(cwd, 'tsconfig.json'), JSON.stringify({ compilerOptions: config, files }));
	project([check]);
	function compile() {
		const result = spawnSync(
			process.execPath,
			[resolve('node_modules', pkgName, 'bin/tsc'), '--pretty', 'false', '--listFiles'],
			{ cwd, encoding: 'utf8' },
		);
		return { status: result.status, log: result.stdout + result.stderr };
	}
	let result = compile();
	save('compile', result);
	if (!candidate && cjs && result.status && result.log.includes('TS7016')) {
		// 1.1.10 shipped just the ESM declaration. Compare its contents in CJS too.
		copyFileSync(join(dist, 'index.d.ts'), join(dist, 'index.d.cts'));
		result = compile();
		save('mapped', result);
	}
	assert.equal(result.status, 0, result.log.slice(0, 600));
	const declaration = join(dist, cjs ? 'index.d.cts' : 'index.d.ts');
	assert.ok(result.log.includes(declaration));
	project([file]);
	const service =
		pkgName === 'ts-current' ? await native(cwd, file, text) : legacy(pkgName, cwd, file, config);
	try {
		assert.ok(
			service.paths.some((p) => p.endsWith(declaration)),
			JSON.stringify(service.paths.slice(-3)),
		);
		const output = {};
		for (const [key, pos] of Object.entries(positions)) {
			const method = key.startsWith('hover') ? 'hover' : key === 'signature' ? key : 'completion';
			output[key] = await service[method](pos);
		}
		output.detail = await service.detail(
			positions.keys,
			output.keys.find((k) => k.includes('plugin-types')),
		);
		const diagnostics = await service.diagnostics();
		save('editor', { paths: service.paths, output, text, positions, diagnostics });
		// Compare locations and codes. The set of expected literals in diagnostic prose can change.
		output.diagnostics = diagnostics
			.filter((d) => !d.severity || d.severity === 1)
			.map((d) => [d.range?.start.line ?? text.slice(0, d.start).split('\n').length - 1, d.code])
			.sort();
		for (const line of negatives) {
			const index = text.split('\n').indexOf(line);
			assert.ok(
				output.diagnostics.some(([n]) => n === index),
				line,
			);
		}
		return output;
	} finally {
		await service.close();
	}
}

function compare(old, next) {
	const delta = {};
	for (const [key, value] of Object.entries(old)) {
		assert.ok(value && JSON.stringify(value).length > 2, key);
		if (key.startsWith('hover') || ['signature', 'detail', 'diagnostics'].includes(key)) {
			const normalize = (v) =>
				JSON.stringify(v, (_, part) => {
					// TS7 reorders the host return union and may choose different property quotes.
					if (key !== 'hoverComposer' || typeof part !== 'string') return part;
					return part
						.replace(/'(Port|Hostname|Protocol)'/g, '"$1"')
						.replace(
							/=> ([^)]+)\) \| undefined$/,
							(_, types) => '=> ' + types.split(' | ').sort().join(' | ') + ') | undefined',
						);
				}).replaceAll(/\s/g, '');
			assert.equal(normalize(next[key]), normalize(value), key);
			continue;
		}
		const name = key.replace('[]', '');
		const additions =
			scripts.includes(name) || ['constructorValue', 'report', 'indexed', 'annotated'].includes(name)
				? [wasm, speculation]
				: name === 'script-src-elem'
					? [speculation]
					: [];
		assert.deepEqual(next[key], [...value, ...additions].sort(), key);
		if (additions.length) delta[key] = additions;
	}
	assert.equal(old.keys.length, 31);
	assert.equal(old.map.length, 31);
	assert.match(JSON.stringify(next.hover), /deprecated/);
	assert.ok(next.host.some((k) => k.startsWith('Hostname')));
	assert.ok(next.crypto.some((k) => k.startsWith('Algorithm')));
	assert.deepEqual(next.algorithm, ['nonce', 'sha256', 'sha384', 'sha512']);
	return delta;
}

export async function checkEditors(old, current, output) {
	for (const compiler of ['ts-legacy', 'ts-node16', 'ts-min', 'ts-current']) {
		const { version } = JSON.parse(readFileSync('node_modules/' + compiler + '/package.json'));
		const modes = compiler === 'ts-legacy' ? ['node'] : ['node16', 'nodenext'];
		if (['ts-min', 'ts-current'].includes(compiler)) modes.push('bundler');
		for (const mode of modes)
			for (const ext of ['node', 'bundler'].includes(mode) ? ['ts'] : ['mts', 'cts']) {
				const id = [version, mode, ext].join('-');
				console.log(id);
				const save = (label, data) =>
					writeFileSync(join(output, id + '-' + label + '.json'), JSON.stringify(data, null, 2));
				const before = await inspect(old, compiler, mode, ext, false, (k, v) => save('old-' + k, v));
				const after = await inspect(current, compiler, mode, ext, true, (k, v) => save('new-' + k, v));
				save('delta', compare(before, after));
			}
	}
}
