import { parse } from 'acorn';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkEditors } from './editors.mjs';

const name = 'csp-typed-directives';
const version = JSON.parse(readFileSync('package.json')).version;
const archive = resolve(process.argv[2] ?? name + '-' + version + '.tgz');
const output = resolve('artifacts', process.version);
mkdirSync(output, { recursive: true });
const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
console.log(process.version, archive, digest);
const expected = [
	'package.json',
	'LICENSE',
	'README.md',
	'CHANGELOG.md',
	'SECURITY.md',
	...['js', 'cjs', 'js.map', 'cjs.map', 'd.ts', 'd.cts'].map((ext) => 'dist/index.' + ext),
];
const contents = execFileSync('tar', ['tzf', archive], { encoding: 'utf8' }).trim().split('\n');
assert.deepEqual(contents.sort(), expected.map((f) => 'package/' + f).sort());

const root = mkdtempSync(join(tmpdir(), 'csp-consumers-'));
const baseline = join(root, 'baseline.tgz');
const integrity = 'rrZ1zjMXPsnxhzL0WD8K+27FIfx/My4POfG0j/U5HgAcZG4xK3odnV6RIcOIiv10p9uOwSUzQH+A1CyutQQa0w==';
const runtime = `
const assert = require('assert').strict;
const pkg = require('csp-typed-directives');
(async () => {
	const esm = await import('csp-typed-directives');
	for (const api of [pkg, esm]) {
		assert.equal(new api.CspDirectives({'img-src':'*'}).getHeaders()['Content-Security-Policy'], 'img-src *;');
		assert.deepEqual(api.directiveNamesList, pkg.directiveNamesList);
	}
	console.log(JSON.stringify({
		esm:Object.keys(esm).sort(), cjs:Object.keys(pkg).sort(),
		map:[...pkg.DirectiveMap].map(([key, value])=>[key,value.categories])
	}));
})().catch(e=>{console.error(e);process.exitCode=1});
`;
function install(label, file) {
	const cwd = join(root, label);
	mkdirSync(cwd);
	writeFileSync(join(cwd, 'package.json'), '{"private":true,"type":"module"}');
	execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', file], { cwd });
	const installed = join(cwd, 'node_modules', name);
	const manifest = JSON.parse(readFileSync(join(installed, 'package.json')));
	assert.equal(manifest.name, name);
	assert.equal(manifest.version, label === 'baseline' ? '1.1.10' : version);
	for (const [key, ext] of Object.entries({ main: 'cjs', module: 'js', types: 'd.ts' })) {
		assert.equal(manifest[key], 'dist/index.' + ext);
	}
	for (const [ext, sourceType] of [
		['js', 'module'],
		['cjs', 'script'],
	]) {
		parse(readFileSync(join(installed, 'dist/index.' + ext), 'utf8'), { ecmaVersion: 2015, sourceType });
	}
	console.log(
		label,
		manifest.version,
		'ES2015 syntax, runtime',
		process.env.SMOKE_NODE || process.execPath,
	);
	writeFileSync(join(cwd, 'smoke.cjs'), runtime);
	const result = execFileSync(process.env.SMOKE_NODE || process.execPath, ['smoke.cjs'], {
		cwd,
		encoding: 'utf8',
	});
	writeFileSync(join(output, label + '.json'), result);
	return { cwd, ...JSON.parse(result) };
}
try {
	execFileSync('curl', [
		'-fsSL',
		'https://registry.npmjs.org/' + name + '/-/' + name + '-1.1.10.tgz',
		'-o',
		baseline,
	]);
	assert.equal(createHash('sha512').update(readFileSync(baseline)).digest('base64'), integrity);
	const old = install('baseline', baseline);
	const current = install('candidate', archive);
	for (const key of ['esm', 'cjs', 'map']) assert.deepEqual(current[key], old[key]);
	assert.equal(old.map.length, 31);
	if (!process.env.SMOKE_NODE) await checkEditors(old, current, output);
} finally {
	rmSync(root, { recursive: true, force: true });
}
