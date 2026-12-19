// Adapted from Yoav Balasiano (@yoavbls), PR #18 (9d6167e).
import { expect, it } from 'vitest';
import { CspDirectives, DirectiveMap, directiveNamesList } from '../src/index.js';

const wasm = 'wasm-unsafe-eval';
const speculation = 'inline-speculation-rules';

it('advertises script keywords only where effective', () => {
	for (const name of directiveNamesList) {
		const values = DirectiveMap.get(name)!.values;
		const scripts = name === 'script-src' || name === 'default-src';
		expect(values.includes(wasm), name).toBe(scripts);
		expect(values.includes(speculation), name).toBe(scripts || name === 'script-src-elem');
	}
});

it('serializes each policy independently, including empty lists', () => {
	const result = new CspDirectives(
		{
			'default-src': '*',
			'script-src': [],
			'script-src-elem': speculation,
		},
		[],
		{
			'default-src': wasm,
			'script-src': ['self', wasm, speculation],
			'script-src-elem': 'none',
		},
	).getHeaders();
	expect(result['Content-Security-Policy']).toBe(
		"default-src *; script-src; script-src-elem 'inline-speculation-rules';",
	);
	expect(result['Content-Security-Policy-Report-Only']).toBe(
		"default-src 'wasm-unsafe-eval'; script-src 'self' 'wasm-unsafe-eval' 'inline-speculation-rules'; script-src-elem 'none';",
	);
});

it.each([wasm, speculation])('preserves %s as a group or policy name', (group) => {
	const headers = new CspDirectives(
		{
			'report-to': group,
			'trusted-types': [group],
		},
		{ group, max_age: 10, endpoints: [] },
	).getHeaders();
	expect(headers['Content-Security-Policy']).toBe(`report-to ${group}; trusted-types ${group};`);
});

it('uses the report subset even when the same directive is enforced', () => {
	const headers = new CspDirectives({ 'script-src': 'self' }, [], { 'script-src': 'none' }).getHeaders();
	expect(headers['Content-Security-Policy']).toBe("script-src 'self';");
	expect(headers['Content-Security-Policy-Report-Only']).toBe("script-src 'none';");
});

it('quotes nonces and hashes once alongside the new script keywords', () => {
	const headers = new CspDirectives({
		'script-src': ['nonce-YWJj', 'sha256-YWJj', wasm, '*'],
	}).getHeaders();
	expect(headers['Content-Security-Policy']).toBe(
		"script-src 'nonce-YWJj' 'sha256-YWJj' 'wasm-unsafe-eval' *;",
	);
});
