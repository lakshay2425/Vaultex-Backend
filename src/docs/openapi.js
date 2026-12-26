// OpenAPI contract for the existing API. No auth-service or future feature routes.
const ref=name=>({$ref:'#/components/schemas/'+name});
const json=schema=>({'application/json':{schema}});
const response=(description,schema)=>({description,content:json(schema)});
const envelope=properties=>({type:'object',required:['success','message'],properties:{success:{type:'boolean'},message:{type:'string'},...properties}});
const errorResponses={
 400:response('Invalid request, missing login cookie, insufficient balance or invalid state',ref('Error')),
 401:response('Invalid, expired or unauthorized authentication token',ref('Error')),
 403:response('Cannot edit or delete another user’s transaction',ref('Error')),
 404:response('Transaction not found',ref('Error')),
 409:response('Money unit mismatch, idempotency conflict, lock busy or profile already exists',ref('Error')),
 429:response('Authenticated user rate limit exceeded',ref('Error')),
 500:response('Unexpected server/database failure',ref('Error'))
};
const moneyHeader={name:'X-Vaultex-Money-Unit',in:'header',required:true,description:'Required on every monetary endpoint. Missing or mismatched returns 409 MONEY_UNIT_UPDATE_REQUIRED before persistence.',schema:{type:'string',enum:['paise']}};
const transactionPath={name:'transactionId',in:'path',required:true,schema:{type:'string',format:'uuid',pattern:'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-7[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'},description:'RFC UUIDv7 transaction ID; old ObjectId and UUIDv4 values are rejected.'};
const idempotencyHeader={name:'X-Idempotency-Key',in:'header',required:true,schema:{type:'string',minLength:1,maxLength:255},description:'Reuse the exact key and validated data when retrying. Per user and operation type.'};
const moneyResponse=(description,schema,extraHeaders={})=>({...response(description,schema),headers:{'X-Vaultex-Money-Unit':{schema:{type:'string',enum:['paise']}},...extraHeaders}});
const moneyOperation=({summary,tags=['Transactions'],parameters=[],requestBody,responses,description})=>({summary,tags,security:[{cookieAuth:[]}],parameters:[moneyHeader,...parameters],...(description?{description}:{}),...(requestBody?{requestBody:{required:true,content:json(requestBody)}}:{}),responses:{...errorResponses,...responses}});
const amount={type:'integer',format:'int64',minimum:1,maximum:100000000000,example:1234,description:'Integer paise. 1234 = INR 12.34; fractional paise and numeric strings rejected.'};
const category={type:'string',minLength:1,maxLength:50,example:'Food'};
const description={type:'string',maxLength:500,nullable:true};
const txnPayload={type:'object',required:['amount','type','date','category'],properties:{amount,type:{type:'string',enum:['income','expense']},date:{type:'string',format:'date-time',description:'Not later than today'},category,description}};
const txnResult=envelope({transactionID:{type:'string',format:'uuid'},transactionData:ref('Transaction')});
const moneyNum={type:'integer',format:'int64',description:'Integer paise, safe JSON number'};
export const openApiDocument={
 openapi:'3.0.3',info:{title:'Vaultex API',version:'1.0.0',description:'Development-only reference. Authentication uses the external auth service cookie; amounts are integer paise.'},
 servers:[{url:'/'}],tags:[{name:'Health'},{name:'Users'},{name:'Transactions'},{name:'Analytics'}],
 paths:{
  '/health':{get:{tags:['Health'],summary:'Health and paise handshake',security:[],responses:{200:moneyResponse('Application is running',{type:'object',properties:{message:{type:'string',example:'Ok'},moneyUnit:{type:'string',enum:['paise']}}})}}},
  '/api/users/check':{get:{tags:['Users'],summary:'Check own shadow profile',security:[{cookieAuth:[]}],responses:{...errorResponses,200:response('Profile status',envelope({exists:{type:'boolean'},user:{...ref('User'),nullable:true}}))}}},
  '/api/users/profile':{post:{tags:['Users'],summary:'Create own shadow profile',security:[{cookieAuth:[]}],requestBody:{required:true,content:json({type:'object',required:['name'],properties:{name:{type:'string',minLength:1}}})},responses:{...errorResponses,201:response('Created',envelope({user:ref('User')}))}}},
  '/api/transactions':{
   get:moneyOperation({summary:'List own active transactions',parameters:[{name:'type',in:'query',schema:{type:'string',enum:['income','expense']}},{name:'category',in:'query',schema:{type:'string'},description:'Normalized case-insensitive category filter'}],responses:{200:moneyResponse('Transactions',envelope({transactions:{type:'array',items:ref('Transaction')}}))}}),
   post:moneyOperation({summary:'Create a transaction',description:'Atomic ledger + balance update; category normalized; existing category reused. Same request with same key returns 200 and Idempotency-Replay. A changed payload with the same key returns 409. User migration imports profiles only; historical keys are not imported.',parameters:[idempotencyHeader],requestBody:txnPayload,responses:{201:moneyResponse('Created',txnResult),200:moneyResponse('Idempotent replay',txnResult,{'Idempotency-Replay':{schema:{type:'string',enum:['true']}}})}})
  },
  '/api/transactions/{transactionId}':{
   patch:moneyOperation({summary:'Update own active transaction',description:'Only amount, category and description are mutable. Empty update and deleted transaction are rejected.',parameters:[transactionPath],requestBody:{type:'object',properties:{amount,category,description},minProperties:1},responses:{200:moneyResponse('Updated',txnResult)}}),
   delete:moneyOperation({summary:'Soft-delete own active transaction',parameters:[transactionPath],responses:{200:moneyResponse('Deleted',envelope({}))}})
  },
  '/api/transactions/lab':{delete:moneyOperation({summary:'Soft-delete own lab transactions',responses:{200:moneyResponse('Deleted lab rows',envelope({deletedCount:{type:'integer'},balance:moneyNum}))}})},
  '/api/analytics':{get:moneyOperation({tags:['Analytics'],summary:'Own active transaction analytics',responses:{200:moneyResponse('Analytics',envelope({totals:{type:'object',properties:{totalIncome:moneyNum,totalExpense:moneyNum,count:{type:'integer'}}},categoryBreakdown:{type:'array',items:{type:'object',properties:{_id:{type:'string'},netBalance:moneyNum}}}}))}})}
 },
 components:{securitySchemes:{cookieAuth:{type:'apiKey',in:'cookie',name:'token',description:'HttpOnly RS256 token set by external auth service; log in separately. Development bypass only when server is explicitly configured.'}},schemas:{
  Error:{type:'object',properties:{message:{type:'string'},error:{type:'string'},code:{type:'string',example:'MONEY_UNIT_UPDATE_REQUIRED'},errStack:{type:'string'},success:{type:'boolean'}}},
  User:{type:'object',properties:{_id:{type:'string'},name:{type:'string'},role:{type:'string'},plan:{type:'string'},createdAt:{type:'string',format:'date-time'},updatedAt:{type:'string',format:'date-time'}}},
  Transaction:{type:'object',properties:{_id:{type:'string',format:'uuid'},userId:{type:'string'},balanceId:{type:'string',format:'uuid'},balance:{type:'string',example:'Online'},categoryId:{type:'string',format:'uuid'},category,amount:moneyNum,type:{type:'string',enum:['income','expense']},date:{type:'string',format:'date-time'},description,idempotencyKey:{type:'string'},deletedAt:{type:'string',format:'date-time',nullable:true},createdAt:{type:'string',format:'date-time'},updatedAt:{type:'string',format:'date-time'}}}
 }}
};
