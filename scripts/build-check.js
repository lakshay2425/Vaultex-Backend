// Plain ESM JavaScript has no compilation step; verify syntax and actual import graph.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
function* files(dir){for(const entry of readdirSync(dir,{withFileTypes:true})){const path=join(dir,entry.name);if(entry.isDirectory())yield* files(path);else if(entry.name.endsWith('.js'))yield path;}}
const paths=['app.js','server.js','drizzle.config.js','eslint.config.js',...files('src'),...files('scripts'),...files('test')];
for(const path of paths){const result=spawnSync(process.execPath,['--check',path],{stdio:'inherit'});if(result.status!==0)process.exit(result.status??1);}
Object.assign(process.env,{NODE_ENV:'production',BYPASS_AUTH:'false',AUTH_URL:'http://127.0.0.1:3001',FRONTEND_URL:'http://127.0.0.1:5173',DATABASE_URL:'postgresql://unused:unused@127.0.0.1:1/vaultex_build'});
const {default:app}=await import('../app.js');
const {closeDatabase}=await import('../src/config/postgres.js');
if(typeof app!=='function')throw new Error('Express application import failed');
await closeDatabase();
console.log('Build validation passed: JavaScript syntax and production app module graph (no server/database startup).');
