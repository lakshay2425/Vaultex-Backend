import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { v4, v7 } from 'uuid';
import { validateTransactionId } from '../src/middleware/validateTransactionId.js';

test('transaction route UUIDv7 validator rejects old IDs, UUIDv4 and invalid RFC variant',async()=>{
 const app=express();
 app.get('/transactions/:id',validateTransactionId({paramName:'id',type:'params'}),(req,res)=>res.json({id:req.transactionId}));
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 const base='http://127.0.0.1:'+server.address().port+'/transactions/';
 try{
  const id=v7();
  const valid=await fetch(base+id.toUpperCase());assert.equal(valid.status,200);assert.equal((await valid.json()).id,id);
  for(const invalid of ['a'.repeat(24),v4(),id.replace(/^(........-....-....-)./,'$1c'),'invalid']){
   const response=await fetch(base+invalid);assert.equal(response.status,400,invalid);assert.deepEqual(await response.json(),{error:'Invalid transaction ID'});
  }
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
