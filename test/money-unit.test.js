import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { requirePaiseContract, moneyUnitHeader } from '../src/middleware/moneyUnit.js';
import { transactionSchema } from '../src/validationSchemas/transaction.js';

test('version gate blocks old money clients before mutation; accepts integer paise', async () => {
    const app = express(); app.use(express.json()); let writes = 0;
    app.post('/api/transactions', requirePaiseContract, (req, res) => { const p = transactionSchema.safeParse(req.body); if (!p.success) return res.sendStatus(400); writes++; res.json({ amount: p.data.amount }); });
    const server = app.listen(0); await new Promise(resolve => server.once('listening', resolve));
    const post = (amount, unit) => fetch('http://localhost:' + server.address().port + '/api/transactions', { method: 'POST', headers: { 'content-type': 'application/json', ...(unit ? { [moneyUnitHeader]: unit } : {}) }, body: JSON.stringify({ balanceId:'0190caa5-b680-7d7c-8d5e-4b3c2a190001', amount, type: 'income', date: '2020-01-01', category: 'Salary' }) });

    try {
        const old = await post(100); assert.equal(old.status, 409); assert.equal(writes, 0); assert.equal((await old.json()).code, 'MONEY_UNIT_UPDATE_REQUIRED');
        assert.equal((await post(12.34, 'rupees')).status, 409);
        const response = await post(10000, 'paise'); assert.equal(response.status, 200); assert.equal(response.headers.get(moneyUnitHeader), 'paise'); assert.equal((await response.json()).amount, 10000);
        assert.equal((await (await post(1234, 'paise')).json()).amount, 1234);
        assert.equal((await post(12.34, 'paise')).status, 400); assert.equal(writes, 2);
    } finally { server.close(); }
});
