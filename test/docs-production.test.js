import test from 'node:test';
import assert from 'node:assert/strict';
test('production hides Swagger JSON, UI and assets and ignores dev auth bypass',async()=>{
 Object.assign(process.env,{NODE_ENV:'production',BYPASS_AUTH:'true',AUTH_URL:'http://127.0.0.1:3001',FRONTEND_URL:'http://127.0.0.1:5173',DATABASE_URL:'postgresql://unused:unused@127.0.0.1:1/vaultex_test'});
 const {default:app}=await import('../app.js');const {closeDatabase}=await import('../src/config/postgres.js');
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));const base='http://127.0.0.1:'+server.address().port;
 try{
 for(const path of ['/api-docs','/api-docs/','/api-docs/openapi.json','/api-docs/swagger-ui.css','/api-docs/swagger-ui-bundle.js'])assert.equal((await fetch(base+path)).status,404,path);
 assert.equal((await fetch(base+'/api/transactions',{headers:{'X-Vaultex-Money-Unit':'paise'}})).status,400);
 const health=await fetch(base+'/health');
 assert.equal(health.status,503);
 assert.equal(health.headers.get('cache-control'),'no-store');
 assert.equal(health.headers.get('x-vaultex-money-unit'),null);
 assert.deepEqual(await health.json(),{message:'Service unavailable'});
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await closeDatabase();}
});
