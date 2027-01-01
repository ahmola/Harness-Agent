import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import vue from 'eslint-plugin-vue';
import globals from 'globals';

export default [
  { ignores: ['dist/'] },
  js.configs.recommended,
  ...vue.configs['flat/recommended'],
  prettier, // 형식은 Prettier가 맡으므로 겹치는 규칙을 끔
  { files: ['src/**'], languageOptions: { globals: globals.browser } },
];
