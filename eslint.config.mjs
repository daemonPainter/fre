// the checks of the Obsidian community directory
import obsidianmd from 'eslint-plugin-obsidianmd';
import globals from 'globals';

export default [
  ...obsidianmd.configs.recommended,
  { files: ['main.js'], languageOptions: { sourceType: 'commonjs', globals: { ...globals.browser } } },
];
