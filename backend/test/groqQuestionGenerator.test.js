import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkUnitCoverage, generateCerebrasQuestions, generateGeminiQuestions, generateGroqQuestions } from '../src/groqQuestionGenerator.js';

const body = {
  subject: 'Physics', questionStyle: 'PROBLEM_SOLVING', oneMarkType: 'MCQ',
  units: [1], chapters: undefined, split: { easy: 100, medium: 0, hard: 0 },
  fileName: 'physics.txt', mimeType: 'text/plain', data: Buffer.from('Unit 1: Ohm law relates voltage, current and resistance.').toString('base64'),
};
const slots = [{ marks: 5, difficulty: 'EASY', bloomLevel: 'K3' }];
const topic = 'Ohm law relates to voltage, current and resistance';
const valid = { questions: [{
  topic,
  subtopic: 'Ohm law', syllabusReference: topic,
  unit: 1,
  openingVerb: 'Apply',
  questionCore: 'Calculate the current through a 6 Î© resistor connected to a 12 V source using Ohm law. Show your calculation.',
  answerCheck: 'Ohm law gives I = V/R = 12/6 = 2 A. Both voltage and resistance are supplied, so the current is uniquely determined.',
  marks: 5, difficulty: 'EASY', bloomLevel: 'K3', bloomSource: 'groq',
  questionType: 'SHORT', options: [], answer: '',
}] };

test('unit coverage accepts balanced marks sections with fewer questions than selected units',()=>{
  const selected=[1,2,3,4,5];
  assert.deepEqual(checkUnitCoverage([{unit:2,marks:10},{unit:3,marks:10},{unit:4,marks:10}],selected),[]);
  const unbalanced=checkUnitCoverage([{unit:1,marks:10},{unit:1,marks:10},{unit:2,marks:10}],selected);
  assert.match(unbalanced[0],/Unit coverage in the .* is not balanced/);
});

test('Cerebras sends schema-constrained requests through its chat completions endpoint', async () => {
  const oldFetch=globalThis.fetch,oldKey=process.env.CEREBRAS_API_KEY,oldFallback=process.env.CEREBRAS_API_KEY_FALLBACK_1,oldModel=process.env.CEREBRAS_MODEL;
  process.env.CEREBRAS_API_KEY='cerebras-test-key';process.env.CEREBRAS_API_KEY_FALLBACK_1='';process.env.CEREBRAS_MODEL='qwen-3.8-27b';
  let url,headers,request;
  globalThis.fetch=async(target,init)=>{url=String(target);headers=init.headers;request=JSON.parse(init.body);return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(valid)}}]})};};
  try{
    const result=await generateCerebrasQuestions({body,text:`Unit 1: ${topic}.`,slots});
    assert.equal(result.length,1);
    assert.equal(result[0].bloomLevel,'K3');
    assert.equal(url,'https://api.cerebras.ai/v1/chat/completions');
    assert.equal(headers.Authorization,'Bearer cerebras-test-key');
    assert.equal(request.model,'qwen-3.8-27b');
    assert.equal(request.response_format.type,'json_schema');
    assert.equal(request.response_format.json_schema.strict,true);
    assert.equal('reasoning_effort' in request,false);
  }finally{
    globalThis.fetch=oldFetch;
    for(const [name,value] of [['CEREBRAS_API_KEY',oldKey],['CEREBRAS_API_KEY_FALLBACK_1',oldFallback],['CEREBRAS_MODEL',oldModel]]){if(value===undefined)delete process.env[name];else process.env[name]=value;}
  }
});

test('Cerebras tries its second configured key after a retryable error', async () => {
  const oldFetch=globalThis.fetch,oldKey=process.env.CEREBRAS_API_KEY,oldFallback=process.env.CEREBRAS_API_KEY_FALLBACK_1,oldModel=process.env.CEREBRAS_MODEL;
  process.env.CEREBRAS_API_KEY='cerebras-first-test-key';process.env.CEREBRAS_API_KEY_FALLBACK_1='cerebras-second-test-key';process.env.CEREBRAS_MODEL='qwen-3.8-27b';
  const used=[];
  globalThis.fetch=async(_url,init)=>{used.push(init.headers.Authorization);if(used.length===1)return {ok:false,status:429,json:async()=>({error:{message:'quota'}})};return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(valid)}}]})};};
  try{
    const result=await generateCerebrasQuestions({body,text:`Unit 1: ${topic}.`,slots});
    assert.equal(result.length,1);
    assert.deepEqual(used,['Bearer cerebras-first-test-key','Bearer cerebras-second-test-key']);
  }finally{
    globalThis.fetch=oldFetch;
    for(const [name,value] of [['CEREBRAS_API_KEY',oldKey],['CEREBRAS_API_KEY_FALLBACK_1',oldFallback],['CEREBRAS_MODEL',oldModel]]){if(value===undefined)delete process.env[name];else process.env[name]=value;}
  }
});

test('Cerebras explains payment-required responses as credits or account setup', async () => {
  const oldFetch=globalThis.fetch,oldKey=process.env.CEREBRAS_API_KEY,oldFallback=process.env.CEREBRAS_API_KEY_FALLBACK_1,oldModel=process.env.CEREBRAS_MODEL;
  process.env.CEREBRAS_API_KEY='cerebras-test-key';process.env.CEREBRAS_API_KEY_FALLBACK_1='';process.env.CEREBRAS_MODEL='qwen-3.8-27b';
  globalThis.fetch=async()=>({ok:false,status:402,json:async()=>({error:{message:'payment required'}})});
  try{
    await assert.rejects(generateCerebrasQuestions({body,text:`Unit 1: ${topic}.`,slots}),error=>error.status===503&&/active subscription or available credits/.test(error.message));
  }finally{
    globalThis.fetch=oldFetch;
    for(const [name,value] of [['CEREBRAS_API_KEY',oldKey],['CEREBRAS_API_KEY_FALLBACK_1',oldFallback],['CEREBRAS_MODEL',oldModel]]){if(value===undefined)delete process.env[name];else process.env[name]=value;}
  }
});

test('Groq structured generation maps questions to the requested syllabus slot', async () => {
  const oldFetch = globalThis.fetch, oldKey = process.env.GROQ_API_KEY, oldModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = 'unit-test-key'; process.env.GROQ_MODEL = 'openai/gpt-oss-20b';
  let request;
  globalThis.fetch = async (_url, init) => {
    request = JSON.parse(init.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(valid) } }] }) };
  };
  try {
    const result = await generateGroqQuestions({ body, text: `Unit 1: ${topic}.`, slots });
    assert.equal(result.length, 1);
    assert.equal(result[0].marks, 5);
    assert.equal(result[0].bloomLevel, 'K3');
    assert.equal(result[0].bloomSource, 'requested-llm');
    assert.equal(result[0].difficulty, 'MEDIUM');
    assert.equal(request.response_format.type, 'json_schema');
    assert.equal(request.model, 'openai/gpt-oss-20b');
    assert.match(request.messages[0].content,/every 10-mark question must contain 3–4 separate labelled subparts/);
    assert.match(request.messages[0].content,/every 16-mark question must contain 4–5/);
    assert.equal(request.response_format.json_schema.schema.properties.questions.maxItems, slots.length + 2);
    assert.ok(request.messages[1].content.includes('Never write phrases'));
    assert.match(request.messages[1].content, /supportingMaterial to an empty string when no stimulus is useful/);
    assert.match(request.messages[1].content, /supportingMaterial to an empty string when no stimulus is useful/);
    assert.match(request.messages[1].content, /For K5, require a substantive judgment/);
    assert.match(request.messages[1].content, /For K6, require a coherent original design/);
    assert.match(request.messages[1].content, /never an entire unit or umbrella heading/);
    assert.equal(typeof request.response_format.json_schema.schema.properties.questions.items.properties.supportingMaterial, 'object');
    assert.equal('options' in request.response_format.json_schema.schema.properties.questions.items.properties, false);
    assert.equal('answer' in request.response_format.json_schema.schema.properties.questions.items.properties, false);
    assert.equal(request.response_format.json_schema.schema.properties.questions.items.properties.openingVerb.type, 'string');
    assert.equal(request.response_format.json_schema.schema.properties.questions.items.properties.questionCore.maxLength, 800);
    assert.equal('topic' in request.response_format.json_schema.schema.properties.questions.items.properties, false);
    assert.ok(request.messages[1].content.includes(`Unit 1: ${topic}`));
    assert.equal('solution' in request.response_format.json_schema.schema.properties.questions.items.properties, false);
    assert.match(request.messages[1].content, /Never include an explanation, answer, worked solution/);
    assert.equal(result[0].answer, '');
    assert.equal('solution' in result[0], false);
    assert.equal('questionType' in request.response_format.json_schema.schema.properties.questions.items.properties, false);
    assert.match(result[0].text, /^Apply calculate the current/);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = oldModel;
  }
});

test('Groq accepts established aliases for computer system architecture terminology', async () => {
  const oldFetch=globalThis.fetch,oldKey=process.env.GROQ_API_KEY,oldModel=process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY='unit-test-key';process.env.GROQ_MODEL='openai/gpt-oss-20b';
  const architectureTopic='Computer System Architecture';
  const architectureBody={...body,questionStyle:'THEORY'};
  const architectureSlots=[{marks:2,difficulty:'MEDIUM',bloomLevel:'K4'}];
  globalThis.fetch=async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({questions:[{
    subtopic:architectureTopic,openingVerb:'Compare',bloomLevel:'K4',questionCore:'Compare computer architecture and system architecture by examining how each describes processor, memory, and I/O organization.',supportingMaterial:'',answerCheck:'Both terms describe the organization of a computer system; the stem asks for a focused comparison of processor, memory, and I/O roles.',
  }]})}}]})});
  try {
    const result=await generateGroqQuestions({body:architectureBody,text:`Unit 1: ${architectureTopic}.`,slots:architectureSlots});
    assert.equal(result.length,1);
    assert.match(result[0].text,/computer architecture/i);
  } finally {
    globalThis.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.GROQ_API_KEY;else process.env.GROQ_API_KEY=oldKey;
    if(oldModel===undefined)delete process.env.GROQ_MODEL;else process.env.GROQ_MODEL=oldModel;
  }
});

test('Groq falls back through configured keys after quota or authentication failures', async () => {
  const oldFetch=globalThis.fetch, keyNames=['GROQ_API_KEY','GROQ_API_KEY_2','GROQ_API_KEY_3','GROQ_API_KEY_4','GROQ_API_KEY_5','GROQ_API_KEY_FALLBACK_1','GROQ_API_KEY_FALLBACK_2','GROQ_API_KEY_FALLBACK_3','GROQ_API_KEY_FALLBACK_4'],oldKeys=Object.fromEntries(keyNames.map(name=>[name,process.env[name]])),oldModel=process.env.GROQ_MODEL;
  for(const name of keyNames)delete process.env[name];
  process.env.GROQ_API_KEY='primary-test-key';process.env.GROQ_API_KEY_FALLBACK_1='fallback-test-key-1';process.env.GROQ_API_KEY_FALLBACK_2='fallback-test-key-2';process.env.GROQ_MODEL='openai/gpt-oss-20b';
  const usedKeys=[];let calls=0;
  globalThis.fetch=async(_url,init)=>{
    usedKeys.push(init.headers.Authorization);calls++;
    if(calls===1)return {ok:false,status:429,json:async()=>({error:{message:'quota'}})};
    if(calls===2)return {ok:false,status:403,json:async()=>({error:{message:'invalid key'}})};
    return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(valid)}}]})};
  };
  try {
    const result=await generateGroqQuestions({body,text:`Unit 1: ${topic}.`,slots});
    assert.equal(result.length,1);
    assert.deepEqual(usedKeys,['Bearer primary-test-key','Bearer fallback-test-key-1','Bearer fallback-test-key-2']);
  } finally {
    globalThis.fetch=oldFetch;
    for(const [name,value] of Object.entries(oldKeys)){if(value===undefined)delete process.env[name];else process.env[name]=value;}
    if(oldModel===undefined)delete process.env.GROQ_MODEL;else process.env.GROQ_MODEL=oldModel;
  }
});

test('Groq reports one safe quota message after every configured key is exhausted', async () => {
  const oldFetch=globalThis.fetch,keyNames=['GROQ_API_KEY','GROQ_API_KEY_2','GROQ_API_KEY_3','GROQ_API_KEY_4','GROQ_API_KEY_5','GROQ_API_KEY_FALLBACK_1','GROQ_API_KEY_FALLBACK_2','GROQ_API_KEY_FALLBACK_3','GROQ_API_KEY_FALLBACK_4'],oldKeys=Object.fromEntries(keyNames.map(name=>[name,process.env[name]])),oldModel=process.env.GROQ_MODEL;
  for(const name of keyNames)delete process.env[name];
  process.env.GROQ_API_KEY='primary-secret-test';process.env.GROQ_API_KEY_FALLBACK_1='fallback-secret-test';process.env.GROQ_API_KEY_FALLBACK_2='';process.env.GROQ_MODEL='openai/gpt-oss-20b';
  let calls=0;
  globalThis.fetch=async()=>{calls++;return {ok:false,status:429,json:async()=>({error:{message:'private provider detail'}})}};
  try {
    await assert.rejects(generateGroqQuestions({body,text:`Unit 1: ${topic}.`,slots}),error=>{
      assert.match(error.message,/rate limit or quota reached for the configured keys/i);
      assert.doesNotMatch(error.message,/primary-secret-test|fallback-secret-test|private provider detail/);
      return true;
    });
    assert.equal(calls,2);
  } finally {
    globalThis.fetch=oldFetch;
    for(const [name,value] of Object.entries(oldKeys)){if(value===undefined)delete process.env[name];else process.env[name]=value;}
    if(oldModel===undefined)delete process.env.GROQ_MODEL;else process.env.GROQ_MODEL=oldModel;
  }
});

test('optional printable ML dataset or diagram material is included with the stem', async () => {
  const oldFetch = globalThis.fetch, oldKey = process.env.GROQ_API_KEY, oldModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = 'unit-test-key'; process.env.GROQ_MODEL = 'openai/gpt-oss-20b';
  const withDataset = structuredClone(valid);
  withDataset.questions[0].supportingMaterial = 'Dataset (hours studied | pass):\n1 | no\n3 | yes\n5 | yes';
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(withDataset) } }] }) });
  try {
    const result = await generateGroqQuestions({ body, text: `Unit 1: ${topic}.`, slots });
    assert.match(result[0].text, /calculate the current/i);
    assert.match(result[0].text, /Dataset \(hours studied \| pass\):\n1 \| no\n3 \| yes\n5 \| yes/);
    assert.equal('supportingMaterial' in result[0], false);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = oldModel;
  }
});

test('a question is kept when it is on-topic but does not repeat the exact subtopic wording', async () => {
  const oldFetch = globalThis.fetch, oldKey = process.env.GROQ_API_KEY, oldModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = 'unit-test-key'; process.env.GROQ_MODEL = 'openai/gpt-oss-20b';
  const onTopic = structuredClone(valid);
  onTopic.questions[0].questionCore = 'using Ohm law, a resistor of 10 Î© carries a current of 2 A; calculate the voltage across it.';
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(onTopic) } }] }) });
  try {
    const result = await generateGroqQuestions({ body, text: `Unit 1: ${topic}.`, slots });
    assert.match(result[0].text, /resistor of 10 Î©/);
    assert.equal(result[0].subtopic, 'Ohm law');
  } finally {
    globalThis.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = oldModel;
  }
});

test('FCFS is recognized as first-come-first-served syllabus wording',async()=>{
  const oldFetch=globalThis.fetch,oldKey=process.env.GROQ_API_KEY,oldModel=process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY='unit-test-key';process.env.GROQ_MODEL='openai/gpt-oss-20b';
  const response=structuredClone(valid);
  response.questions[0]={...response.questions[0],topic:'First come first served scheduling',subtopic:'First come first served scheduling',syllabusReference:'First come first served scheduling',questionCore:'Apply FCFS scheduling to processes P1, P2 and P3 with CPU bursts of 4, 3 and 2 ms. Calculate their waiting times and the average waiting time.',answerCheck:'The waiting times are 0, 4 and 7 ms; the average waiting time is (0 + 4 + 7) / 3 = 3.67 ms.',marks:5,difficulty:'MEDIUM',bloomLevel:'K3'};
  globalThis.fetch=async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(response)}}]})});
  try{
    const result=await generateGroqQuestions({body:{...body,questionStyle:'PROBLEM_SOLVING'},text:'Unit 1: First come first served scheduling.',slots:[{marks:5,difficulty:'EASY',bloomLevel:'K3',questionStyle:'PROBLEM_SOLVING'}]});
    assert.equal(result[0].subtopic,'First come first served scheduling');
    assert.match(result[0].text,/FCFS scheduling/i);
  }finally{
    globalThis.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.GROQ_API_KEY;else process.env.GROQ_API_KEY=oldKey;
    if(oldModel===undefined)delete process.env.GROQ_MODEL;else process.env.GROQ_MODEL=oldModel;
  }
});

test('Groq retries invalid math once, then reports quality issues instead of accepting it', async () => {
  const oldFetch = globalThis.fetch, oldKey = process.env.GROQ_API_KEY, oldModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = 'unit-test-key'; process.env.GROQ_MODEL = 'openai/gpt-oss-20b';
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    const invalid = structuredClone(valid);
    invalid.questions[0].questionCore = 'Ohmâ€™s law and explain its purpose.';
    invalid.questions[0].answer = '';
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(invalid) } }] }) };
  };
  try {
    await assert.rejects(generateGroqQuestions({ body, text: `Unit 1: ${topic}.`, slots }), /failed quality checks/);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = oldModel;
  }
});

test('Groq rejects template filler and requires a concrete numerical problem without a solution', async () => {
  const oldFetch = globalThis.fetch, oldKey = process.env.GROQ_API_KEY, oldModel = process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY = 'unit-test-key'; process.env.GROQ_MODEL = 'openai/gpt-oss-20b';
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    const invalid = structuredClone(valid);
    invalid.questions[0].questionCore = 'Develop your response with a relevant example and clear reasoning.';
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(invalid) } }] }) };
  };
  try {
    await assert.rejects(generateGroqQuestions({ body, text: `Unit 1: ${topic}.`, slots }), /failed quality checks/);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.GROQ_MODEL; else process.env.GROQ_MODEL = oldModel;
  }
});

test('Gemini sends a backend-held key and schema-constrained syllabus prompt', async () => {
  const oldFetch=globalThis.fetch,oldKey=process.env.GEMINI_API_KEY,oldFallback1=process.env.GEMINI_API_KEY_FALLBACK_1,oldFallback2=process.env.GEMINI_API_KEY_FALLBACK_2,oldModel=process.env.GEMINI_MODEL;
  process.env.GEMINI_API_KEY='unit-test-key';process.env.GEMINI_MODEL='gemini-3.8-flash';
  delete process.env.GEMINI_API_KEY_FALLBACK_1;delete process.env.GEMINI_API_KEY_FALLBACK_2;
  let url,request,headers;
  globalThis.fetch=async (u,init)=>{url=u;request=JSON.parse(init.body);headers=init.headers;return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify(valid)}]},finishReason:'STOP'}]})}};
  try {
    const result=await generateGeminiQuestions({body:{...body,questionStyle:'PROBLEM_SOLVING'},text:`Unit 1: ${topic}.`,slots});
    assert.equal(result.length,1);
    assert.match(url,/models\/gemini-3\.8-flash:generateContent$/);
    assert.equal(headers['x-goog-api-key'],'unit-test-key');
    assert.equal(request.generationConfig.responseMimeType,'application/json');
    assert.match(request.systemInstruction.parts[0].text,/every 10-mark question must contain 3–4 separate labelled subparts/);
    const schema=request.generationConfig.responseJsonSchema.properties.questions;
    assert.equal(schema.minItems,1);
    assert.equal('enum' in schema.items.properties.subtopic,false);
    assert.equal('enum' in schema.items.properties.openingVerb,false);
    assert.equal('options' in schema.items.properties,false);
    assert.equal('answer' in schema.items.properties,false);
    assert.match(request.contents[0].parts[0].text,/K1 Remember/);
    assert.match(request.contents[0].parts[0].text,/K1\/K2 to EASY, K3\/K4 to MEDIUM, and K5\/K6 to HARD/);
    assert.match(request.contents[0].parts[0].text,/10 marks requires a substantial response with 3–4 linked subparts/);
    assert.match(request.contents[0].parts[0].text,/16 marks requires an integrated response with 4–5 linked subparts/);
    assert.match(request.contents[0].parts[0].text,/put each subpart on a separate line and label them/);
    assert.match(request.contents[0].parts[0].text,/the full response must require more than a single sentence/);
    assert.match(request.contents[0].parts[0].text,/authors, publishers, or books/);
    assert.match(request.contents[0].parts[0].text,/Use GATE as a reference for question quality only/);
    assert.match(request.contents[0].parts[0].text,/State all assumptions, definitions, input values, units, boundary conditions/);
    assert.match(request.contents[0].parts[0].text,/Do not copy or paraphrase past GATE questions/);
    assert.equal(result[0].bloomSource,'requested-llm');
  } finally {
    globalThis.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=oldKey;
    if(oldFallback1===undefined)delete process.env.GEMINI_API_KEY_FALLBACK_1;else process.env.GEMINI_API_KEY_FALLBACK_1=oldFallback1;
    if(oldFallback2===undefined)delete process.env.GEMINI_API_KEY_FALLBACK_2;else process.env.GEMINI_API_KEY_FALLBACK_2=oldFallback2;
    if(oldModel===undefined)delete process.env.GEMINI_MODEL;else process.env.GEMINI_MODEL=oldModel;
  }
});

test('Gemini starts at most three large-paper batches concurrently', async () => {
  const oldFetch=globalThis.fetch,oldKey=process.env.GEMINI_API_KEY,oldFallback1=process.env.GEMINI_API_KEY_FALLBACK_1,oldFallback2=process.env.GEMINI_API_KEY_FALLBACK_2;
  process.env.GEMINI_API_KEY='unit-test-key';delete process.env.GEMINI_API_KEY_FALLBACK_1;delete process.env.GEMINI_API_KEY_FALLBACK_2;
  let active=0,maxActive=0,calls=0;
  globalThis.fetch=async()=>{active++;calls++;maxActive=Math.max(maxActive,active);await new Promise(resolve=>setTimeout(resolve,15));active--;return {ok:false,status:400,json:async()=>({error:{message:'test stop'}})}};
  try {
    await assert.rejects(generateGeminiQuestions({body:{...body,questionStyle:'THEORY'},text:`Unit 1: ${topic}.`,slots:Array.from({length:31},(_,i)=>({...slots[0],bloomLevel:['K1','K2','K3','K4','K5','K6'][i%6]}))}));
    assert.equal(calls,3);
    assert.equal(maxActive,3);
  } finally {
    globalThis.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=oldKey;
    if(oldFallback1===undefined)delete process.env.GEMINI_API_KEY_FALLBACK_1;else process.env.GEMINI_API_KEY_FALLBACK_1=oldFallback1;
    if(oldFallback2===undefined)delete process.env.GEMINI_API_KEY_FALLBACK_2;else process.env.GEMINI_API_KEY_FALLBACK_2=oldFallback2;
  }
});

test('Gemini uses two fallback keys after retryable primary-key failures', async () => {
  const oldFetch=globalThis.fetch,oldKey=process.env.GEMINI_API_KEY,oldFallback1=process.env.GEMINI_API_KEY_FALLBACK_1,oldFallback2=process.env.GEMINI_API_KEY_FALLBACK_2,oldModel=process.env.GEMINI_MODEL;
  process.env.GEMINI_API_KEY='unit-test-primary';process.env.GEMINI_API_KEY_FALLBACK_1='unit-test-fallback-one';process.env.GEMINI_API_KEY_FALLBACK_2='unit-test-fallback-two';process.env.GEMINI_MODEL='gemini-3.8-flash';
  const usedKeys=[];let attempt=0;
  globalThis.fetch=async (_url,init)=>{
    usedKeys.push(init.headers['x-goog-api-key']);attempt++;
    if(attempt===1)return {ok:false,status:429,json:async()=>({error:{message:'quota'}})};
    if(attempt===2)return {ok:false,status:503,json:async()=>({error:{message:'temporarily unavailable'}})};
    return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify(valid)}]},finishReason:'STOP'}]})};
  };
  try{
    const result=await generateGeminiQuestions({body:{...body,questionStyle:'PROBLEM_SOLVING'},text:`Unit 1: ${topic}.`,slots});
    assert.equal(result.length,1);
    assert.deepEqual(usedKeys,['unit-test-primary','unit-test-fallback-one','unit-test-fallback-two']);
  }finally{
    globalThis.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=oldKey;
    if(oldFallback1===undefined)delete process.env.GEMINI_API_KEY_FALLBACK_1;else process.env.GEMINI_API_KEY_FALLBACK_1=oldFallback1;
    if(oldFallback2===undefined)delete process.env.GEMINI_API_KEY_FALLBACK_2;else process.env.GEMINI_API_KEY_FALLBACK_2=oldFallback2;
    if(oldModel===undefined)delete process.env.GEMINI_MODEL;else process.env.GEMINI_MODEL=oldModel;
  }
});

test('Gemini rotates through two fallback keys after retryable failures without exposing them', async () => {
  const oldFetch=globalThis.fetch,oldKey=process.env.GEMINI_API_KEY,oldFallback1=process.env.GEMINI_API_KEY_FALLBACK_1,oldFallback2=process.env.GEMINI_API_KEY_FALLBACK_2;
  process.env.GEMINI_API_KEY='test-primary';process.env.GEMINI_API_KEY_FALLBACK_1='test-fallback-one';process.env.GEMINI_API_KEY_FALLBACK_2='test-fallback-two';
  const usedKeys=[];let call=0;
  globalThis.fetch=async (_url,init)=>{
    usedKeys.push(init.headers['x-goog-api-key']);call++;
    if(call===1)return {ok:false,status:429,json:async()=>({error:{message:'quota'}})};
    if(call===2)return {ok:false,status:403,json:async()=>({error:{message:'invalid key'}})};
    return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify(valid)}]},finishReason:'STOP'}]})};
  };
  try{
    const result=await generateGeminiQuestions({body:{...body,questionStyle:'PROBLEM_SOLVING'},text:`Unit 1: ${topic}.`,slots});
    assert.equal(result.length,1);
    assert.deepEqual(usedKeys,['test-primary','test-fallback-one','test-fallback-two']);
  }finally{
    globalThis.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=oldKey;
    if(oldFallback1===undefined)delete process.env.GEMINI_API_KEY_FALLBACK_1;else process.env.GEMINI_API_KEY_FALLBACK_1=oldFallback1;
    if(oldFallback2===undefined)delete process.env.GEMINI_API_KEY_FALLBACK_2;else process.env.GEMINI_API_KEY_FALLBACK_2=oldFallback2;
  }
});

test('generation rewrites questions about document metadata instead of keeping them', async () => {
  const oldFetch=globalThis.fetch,oldKey=process.env.GROQ_API_KEY,oldModel=process.env.GROQ_MODEL;
  process.env.GROQ_API_KEY='unit-test-key';process.env.GROQ_MODEL='openai/gpt-oss-20b';
  let calls=0;const prompts=[];
  globalThis.fetch=async (_url,init)=>{
    prompts.push(JSON.parse(init.body).messages[1].content);
    calls++;
    const response=calls===1?structuredClone(valid):structuredClone(valid);
    if(calls===1)response.questions[0].questionCore='List the subjects included in the syllabus across academic years.';
    return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(response)}}]})};
  };
  try{
    const result=await generateGroqQuestions({body,text:`Unit 1: ${topic}.`,slots});
    assert.equal(calls,2);
    assert.match(prompts[0],/Never ask students to describe the document or its organization/);
    assert.match(prompts[1],/document metadata or course coverage/);
    assert.doesNotMatch(result[0].text,/syllabus|academic years|subjects included/i);
  }finally{
    globalThis.fetch=oldFetch;
    if(oldKey===undefined)delete process.env.GROQ_API_KEY;else process.env.GROQ_API_KEY=oldKey;
    if(oldModel===undefined)delete process.env.GROQ_MODEL;else process.env.GROQ_MODEL=oldModel;
  }
});

test('Bloom level sets exact question difficulty from K1 through K6', async () => {
  const oldFetch=globalThis.fetch,oldKey=process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY='unit-test-key';
  const levels=[['K1','Define'],['K2','Explain'],['K3','Apply'],['K4','Analyze'],['K5','Evaluate'],['K6','Design']];
  const taskByLevel={K1:'the Ohm law equation.',K2:'how Ohm law relates voltage, current and resistance.',K3:'the current using Ohm law for 12 V across 6 Ω.',K4:'whether Ohm law predicts twice the current when voltage doubles at fixed resistance.',K5:'whether lower or higher resistance limits current better under Ohm law; judge using current and safety as criteria.',K6:'a resistor arrangement using Ohm law that keeps current below 1 A; specify two constraints and how the limit is verified.'};
  const questions=levels.map(([bloomLevel,openingVerb])=>({...valid.questions[0],bloomLevel,openingVerb,questionCore:taskByLevel[bloomLevel]}));
  globalThis.fetch=async()=>({ok:true,json:async()=>({candidates:[{content:{parts:[{text:JSON.stringify({questions})}]},finishReason:'STOP'}]})});
  try {
    const result=await generateGeminiQuestions({body:{...body,questionStyle:'MIXED'},text:`Unit 1: ${topic}.`,slots:levels.map(([bloomLevel])=>({marks:5,difficulty:'HARD',bloomLevel}))});
    assert.deepEqual(result.map(q=>q.difficulty),['EASY','EASY','MEDIUM','MEDIUM','HARD','HARD']);
  } finally {globalThis.fetch=oldFetch;if(oldKey===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=oldKey;}
});
