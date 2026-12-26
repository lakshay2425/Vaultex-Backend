import globals from 'globals';
export default [
 { ignores:['node_modules/**','dist/**','coverage/**','drizzle/meta/**','.husky/_/**'] },
 { files:['**/*.js'],languageOptions:{ecmaVersion:'latest',sourceType:'module',globals:globals.node},
   rules:{'no-undef':'error','no-unreachable':'error','no-dupe-keys':'error','no-redeclare':'error','no-constant-condition':'error','no-invalid-regexp':'error','no-func-assign':'error','no-unsafe-finally':'error'} }
];
