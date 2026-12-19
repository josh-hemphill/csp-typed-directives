import { defineConfig } from 'tsdown';

export default defineConfig({
	entry: ['src/index.ts'],
	format: ['esm', 'cjs'],
	target: 'es2017',
	sourcemap: true,
	dts: true,
	fixedExtension: false,
});
