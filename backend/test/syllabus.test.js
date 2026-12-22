import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateSyllabusPaper, planPaper, syllabusBody } from '../src/syllabusGenerator.js';
import { extractSyllabusText, transcribeSyllabusVisual, syllabusTopics } from '../src/localModel.js';
// Keep these broad syllabus tests deterministic and offline. Provider
// behavior is covered by groqQuestionGenerator.test.js with mocked requests.
process.env.AI_PROVIDER = 'local';
const body={fileName:'s.txt',mimeType:'text/plain',data:Buffer.from('Unit 1: Arrays, stacks and queues.').toString('base64'),totalMarks:25,count:5,split:{easy:40,medium:40,hard:20}};
test('Java plans exact marks and rounded counts, including small papers', async () => {
  for (const count of [1, 2, 5, 17, 50]) {
    const plan = await planPaper(count * 3 + 1, count, body.split);
    assert.equal(plan.length, count);
    assert.equal(plan.reduce((sum, q) => sum + q.marks, 0), count * 3 + 1);
  }
  assert.deepEqual((await planPaper(25, 5, body.split)).map(q => q.difficulty), ['EASY', 'EASY', 'MEDIUM', 'MEDIUM', 'HARD']);
});
test('validates upload metadata, marks and split', () => {
  assert.equal(syllabusBody.parse(body).questionStyle, 'MIXED');
  for (const questionStyle of ['THEORY', 'PROBLEM_SOLVING', 'MIXED']) {
    assert.equal(syllabusBody.safeParse({ ...body, questionStyle }).success, true);
  }
  for (const change of [{ mimeType: 'application/exe' }, { totalMarks: 2 }, { count: 51 }, { split: { easy: 50, medium: 50, hard: 50 } }, { data: 'bad!' }, {units:[]}, {units:[0]}, {questionStyle:'UNSUPPORTED'}]) {
    assert.equal(syllabusBody.safeParse({ ...body, ...change }).success, false);
  }
  for (const mimeType of ['image/jpeg', 'image/png', 'image/webp']) assert.equal(syllabusBody.safeParse({ ...body, mimeType }).success, true);
});

test('reads a syllabus photo through Gemini and validates its image bytes', async () => {
  const oldFetch=globalThis.fetch, oldKey=process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY='test-key';
  let request;
  globalThis.fetch=async(url,options)=>{request={url,body:JSON.parse(options.body)};return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:'Unit 1: Binary search trees, insertion and deletion operations.'}]}}]})}};
  try {
    const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.from('photo-data')]);
    const text=await extractSyllabusText({mimeType:'image/png',data:png.toString('base64')});
    assert.match(text,/Binary search trees/);
    assert.equal(request.body.contents[0].parts[1].inlineData.mimeType,'image/png');
    await assert.rejects(extractSyllabusText({mimeType:'image/png',data:Buffer.from('not an image').toString('base64')}),e=>e.status===400);
  } finally {
    globalThis.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=oldKey;
  }
});

test('Gemini can transcribe scanned PDF content as well as image uploads', async () => {
  const oldFetch=globalThis.fetch,oldKey=process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY='test-key';
  let mimeType;
  globalThis.fetch=async(_url,options)=>{mimeType=JSON.parse(options.body).contents[0].parts[1].inlineData.mimeType;return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:'Unit 1: Digital logic, Boolean algebra, logic gates and combinational circuits.'}]}}]})}};
  try {
    const text=await transcribeSyllabusVisual(Buffer.from('%PDF-scanned').toString('base64'),'application/pdf');
    assert.match(text,/Boolean algebra/);
    assert.equal(mimeType,'application/pdf');
  } finally {
    globalThis.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=oldKey;
  }
});

test('scanned syllabus OCR moves to the next key after a timeout', async () => {
  const oldFetch=globalThis.fetch, oldKeys=Object.fromEntries(['GEMINI_API_KEY','GEMINI_API_KEY_2','GEMINI_API_KEY_3','GEMINI_API_KEY_4','GEMINI_API_KEY_5','GEMINI_API_KEY_FALLBACK_1','GEMINI_API_KEY_FALLBACK_2','GEMINI_API_KEY_FALLBACK_3','GEMINI_API_KEY_FALLBACK_4'].map(name=>[name,process.env[name]]));
  for(const name of Object.keys(oldKeys))delete process.env[name];
  process.env.GEMINI_API_KEY='timed-out-key';process.env.GEMINI_API_KEY_2='working-key';
  let calls=0,used=[];
  globalThis.fetch=async(_url,options)=>{used.push(options.headers['x-goog-api-key']);if(++calls===1){const error=new Error('timeout');error.name='TimeoutError';throw error;}return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:'Unit 1: Binary search trees, rotations and deletion.'}]}}]})}};
  try {
    const text=await transcribeSyllabusVisual(Buffer.from('%PDF-scanned').toString('base64'),'application/pdf');
    assert.match(text,/Binary search trees/);
    assert.deepEqual(used,['timed-out-key','working-key']);
  } finally {
    globalThis.fetch=oldFetch;
    for(const [name,value] of Object.entries(oldKeys))if(value===undefined)delete process.env[name];else process.env[name]=value;
  }
});

test('provider fallback can continue from Groq to Gemini',async()=>{
 const oldFetch=globalThis.fetch;
 const keyNames=['GROQ_API_KEY','GROQ_API_KEY_2','GROQ_API_KEY_3','GROQ_API_KEY_4','GROQ_API_KEY_5','GROQ_API_KEY_FALLBACK_1','GROQ_API_KEY_FALLBACK_2','GROQ_API_KEY_FALLBACK_3','GROQ_API_KEY_FALLBACK_4','GEMINI_API_KEY','GEMINI_API_KEY_2','GEMINI_API_KEY_3','GEMINI_API_KEY_4','GEMINI_API_KEY_5','GEMINI_API_KEY_FALLBACK_1','GEMINI_API_KEY_FALLBACK_2','GEMINI_API_KEY_FALLBACK_3','GEMINI_API_KEY_FALLBACK_4'];
 const old={AI_PROVIDER:process.env.AI_PROVIDER,AI_FALLBACK_PROVIDER:process.env.AI_FALLBACK_PROVIDER,GROQ_MODEL:process.env.GROQ_MODEL,GEMINI_MODEL:process.env.GEMINI_MODEL,...Object.fromEntries(keyNames.map(name=>[name,process.env[name]]))};
 for(const name of keyNames)delete process.env[name];
 process.env.AI_PROVIDER='groq';process.env.AI_FALLBACK_PROVIDER='gemini';process.env.GROQ_API_KEY='groq-test-key';process.env.GROQ_MODEL='openai/gpt-oss-20b';process.env.GEMINI_API_KEY='gemini-test-key';process.env.GEMINI_MODEL='gemini-3.8-flash';
 const used=[];
 globalThis.fetch=async(url)=>{const target=String(url);used.push(target.includes('groq.com')?'groq':'gemini');return {ok:false,status:used.at(-1)==='groq'?429:503,json:async()=>({error:{message:'temporary test outage'}})}};
 try{
   const input={...body,data:Buffer.from('Unit 1: Binary search trees and AVL rotations.').toString('base64'),totalMarks:2,count:1,markCounts:{2:1},units:[1]};
   await assert.rejects(generateSyllabusPaper(input),error=>{assert.equal(error.status,503);assert.match(error.message,/Gemini is temporarily unavailable/i);return true;});
   assert.deepEqual(used,['groq','gemini']);
 }finally{
   globalThis.fetch=oldFetch;
   for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;
 }
});

test('Roman unit headings and wrapped OCR topic lines retain all unit assignments',()=>{
  const topics=syllabusTopics(`Unit — I\nOperating Systems Overview: Introduction — Process Scheduling — Security\nand Protection — Virtualization.\n9+3\nUnit — II\nCPU Scheduling: Criteria — Algorithms.\nUnit III\nSemaphores — Deadlock Detection.\nUnit - IV\nPaging — Demand Paging.\nUnit-V\nHDD Scheduling — File System.`);
  assert.deepEqual([...new Set(topics.map(item=>item.unit))],[1,2,3,4,5]);
  assert.ok(topics.some(item=>item.unit===1&&item.topic==='Security and Protection'));
  assert.ok(topics.some(item=>item.unit===2&&/CPU Scheduling/.test(item.topic)));
  assert.ok(topics.some(item=>item.unit===5&&/File System/.test(item.topic)));
  assert.ok(topics.every(item=>!/^9\+3$/.test(item.topic)));
});

test('standalone Introduction headings are ignored while their concrete syllabus topics are retained',()=>{
  const topics=syllabusTopics(`Unit - I\nOperating Systems Overview:\nIntroduction - Computer System Organization - Computer System Architecture - Operations - Resource Management - Security and Protection.\nUnit - II\nProcess Scheduling - Interprocess Communication.\nUnit - V\nMass Storage Structure: Overview - HDD Scheduling - File System Implementation.`);
  assert.ok(!topics.some(item=>item.topic==='Introduction'));
  assert.ok(!topics.some(item=>item.topic==='Mass Storage Structure: Overview'));
  assert.ok(topics.some(item=>item.unit===1&&item.topic==='Computer System Organization'));
  assert.ok(topics.some(item=>item.unit===1&&item.topic==='Resource Management'));
  assert.ok(topics.some(item=>item.unit===2&&item.topic==='Process Scheduling'));
  assert.ok(topics.some(item=>item.unit===5&&item.topic==='HDD Scheduling'));
});

test('reports actionable messages when syllabus extraction returns too little text', async () => {
  const oldFetch=globalThis.fetch,oldKey=process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY='unit-test-key';
  globalThis.fetch=async()=>({ok:true,json:async()=>({candidates:[{content:{parts:[{text:'Unit 1: AI'}]}}]})});
  try {
    const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.from('photo-data')]);
    await assert.rejects(extractSyllabusText({mimeType:'image/png',data:png.toString('base64')}),/could not read enough syllabus text.*clear, well-lit image/i);
    await assert.rejects(extractSyllabusText({...body,data:Buffer.from('Unit 1: AI').toString('base64')}),/TXT file contains only 10 readable characters/i);
    await assert.rejects(extractSyllabusText({...body,mimeType:'application/pdf',data:Buffer.from('%PDF-1.7').toString('base64')}),/No readable syllabus text could be recovered from this PDF.*scanned-page reading/i);
  } finally {
    globalThis.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=oldKey;
  }
});

test('syllabus generation is restricted to the selected units',async()=>{
 const syllabus='Unit 1: Binary search trees and AVL rotations.\nUnit 2: Bayes theorem and conditional probability.\nUnit 3: K-means clustering and centroid updates.';
 const input={...body,data:Buffer.from(syllabus).toString('base64'),units:[2],totalMarks:5,count:1,markCounts:{5:1}};
 const result=await generateSyllabusPaper(input);
 assert.ok(result.paper.questions.every(q=>q.unit===2));
 assert.ok(result.paper.questions.every(q=>/Bayes|probability/i.test(q.syllabusReference)));
 await assert.rejects(generateSyllabusPaper({...input,units:[5]}),/No syllabus chapters match/);
});

test('invalid PDFs fail locally and generation never uses fetch',async()=>{
 await assert.rejects(generateSyllabusPaper({...body,mimeType:'application/pdf'}),e=>e.status===400);
 const old=globalThis.fetch;globalThis.fetch=()=>assert.fail('Local generation must not call the network');
 try{const result=await generateSyllabusPaper({...body,totalMarks:4,count:2,markCounts:{2:2},bloomCounts:{2:{K1:1,K2:1}}});
 assert.deepEqual(result.paper.questions.map(q=>q.bloomLevel),['K1','K2']);assert.equal(result.paper.totalMarks,4);
 }finally{globalThis.fetch=old;}
});
