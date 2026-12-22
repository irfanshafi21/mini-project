import 'dotenv/config';
import { createHash } from 'node:crypto';
import { HttpError } from './errors.js';
import { BLOOM_VERBS, classifyBloom, startsWithBloomVerb } from './blooms.js';
import { classifySourceQuestionStyle, syllabusTopics } from './localModel.js';
import { createSyllabusRetriever } from './syllabusRetrieval.js';

const bloomLevels = ['K1', 'K2', 'K3', 'K4', 'K5', 'K6'];
const rejectedGroqKeyHashes = new Set();
const rejectedCerebrasKeyHashes = new Set();
const groqKeyHash = key => createHash('sha256').update(key).digest('hex');
// Bloom level determines the displayed difficulty exactly.
const bloomDifficulty = { K1: 'EASY', K2: 'EASY', K3: 'MEDIUM', K4: 'MEDIUM', K5: 'HARD', K6: 'HARD' };
function difficultyForBloom(difficulty, bloomLevel) {
  return bloomDifficulty[bloomLevel] || difficulty;
}
// Keep only verbs that form natural exam-question openings. The source Bloom
// vocabulary also contains nouns and phrases that produce malformed stems.
const questionOpeningVerbs = {
  K1: ['Choose', 'Define', 'Find', 'Label', 'List', 'Match', 'Name', 'Recall', 'Select', 'Show', 'Spell', 'What', 'When', 'Where', 'Which', 'Who', 'Why'],
  K2: ['Classify', 'Compare', 'Contrast', 'Demonstrate', 'Explain', 'Illustrate', 'Infer', 'Interpret', 'Outline', 'Summarize'],
  // Keep K3 openings aligned with the college Bloom vocabulary used by
  // startsWithBloomVerb; otherwise a valid numerical question can be rejected.
  K3: ['Apply', 'Experiment with', 'Make use of', 'Build', 'Choose', 'Construct', 'Develop', 'Identify', 'Model', 'Organize', 'Plan', 'Select', 'Solve', 'Utilize'],
  K4: ['Analyze', 'Categorize', 'Compare', 'Contrast', 'Debug', 'Distinguish', 'Examine', 'Inspect', 'Simplify'],
  K5: ['Assess', 'Compare', 'Conclude', 'Criticize', 'Decide', 'Defend', 'Determine', 'Evaluate', 'Judge', 'Justify', 'Prioritize', 'Prove', 'Rate', 'Recommend', 'Support', 'Value'],
  K6: ['Adapt', 'Build', 'Combine', 'Compile', 'Compose', 'Construct', 'Create', 'Design', 'Develop', 'Implement', 'Formulate', 'Improve', 'Invent', 'Modify', 'Originate', 'Plan', 'Propose', 'Solve', 'Write'],
};
const mathTopic = /\b(math(?:ematics)?|algebra|equation|calculus|integral|integration|differentiat(?:ion|e)|matrix|matrices|determinant|probability|statistics|numerical method|number system|boolean algebra|logic design|circuit|ohm|voltage|current|resistance|force|motion|kinematic|stress|strain|thermodynamic|heat transfer|pressure|fluid mechanics|beam|scheduling|subnet|network address|entropy|information gain|gini|feature scaling|normalization|normalisation|standardization|standardisation|distance|regression|gradient descent|loss function)\b/i;
const mathTask = /\b(apply|calculate|compute|solve|evaluate|find|determine|derive|simplify|differentiate|integrate|trace|convert|estimate|prove)\b/i;
const bannedGenericWording = /\b(?:of your choice|your own example|own example|relevant example|support your response|develop your response|clear reasoning|as an example of your choice|an application of your choice|a practical example of your choice|give (?:one|an?) (?:relevant |suitable )?example|provide (?:one|an?) (?:relevant |suitable )?example|with (?:one|an?) relevant example)\b/i;
const bannedDocumentMetaWording = /\b(?:syllabus|course outline|course structure|course content|academic year|examination year|exam year|author|publisher|textbook|reference book|book title|isbn|reading list|learning outcomes?|listed subjects?|subjects? (?:covered|included|offered)|topics? (?:covered|included|listed|in the syllabus)|topic coverage|across (?:both |multiple )?(?:academic |examination )?years?)\b/i;
const stopWords = new Set(['about','after','against','along','among','based','before','between','during','from','into','over','through','under','using','with','within','your','what','which','that','this','their','there','these','those','such','main','basic','introduction','concept','concepts','topic','unit']);
const genericTopicWords = new Set(['thermodynamic','thermodynamics','property','properties','system','systems','process','processes','law','laws','concept','concepts','basic','introduction','analysis','application','applications','study','method','methods']);
const questionStyleOf = question => classifySourceQuestionStyle(question.text);

const normalize = value => String(value || '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function questionUsesSubtopic(questionText, subtopic) {
  const canonical = value => normalize(value)
    .replace(/\bfirst come first served\b/g, 'fcfs')
    .replace(/\bfirst come first serve\b/g, 'fcfs');
  const question = canonical(questionText);
  const concept = canonical(subtopic);
  if (!question || !concept) return false;
  if (concept.length >= 8 && question.includes(concept)) return true;
  // Accept established terminology used interchangeably in computer science
  // syllabi and exam questions (for example HDD scheduling / disk scheduling).
  // These are narrow aliases, not a general semantic bypass of grounding.
  const aliases = {
    hdd: ['disk', 'hard disk', 'hard drive'],
    'hard disk': ['hdd', 'disk'],
    'computer system organization': ['computer organization', 'system architecture', 'computer architecture'],
    'computer organization': ['computer system organization', 'system architecture', 'computer architecture'],
    'computer system architecture': ['computer architecture', 'system architecture', 'computer organization'],
    'computer architecture': ['computer system architecture', 'system architecture', 'computer organization'],
    'cpu scheduling': ['process scheduling'],
    'process scheduling': ['cpu scheduling'],
  };
  const expanded = [concept, ...Object.entries(aliases)
    .filter(([term]) => new RegExp(`(?:^|\\b)${term.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}(?:$|\\b)`).test(concept))
    .flatMap(([, alternatives]) => alternatives)];
  if (expanded.some(value => value.length >= 5 && question.includes(canonical(value)))) return true;
  const tokens = concept.split(/\s+/).filter(token => token.length > 2 && !stopWords.has(token) && !genericTopicWords.has(token));
  const questionTokens = question.split(/\s+/);
  const anchors = tokens.length ? tokens : concept.split(/\s+/).filter(token => token.length > 2 && !stopWords.has(token));
  if (!anchors.length) return false;
  const matched = anchors.filter(anchor => questionTokens.some(token => token === anchor || (Math.min(anchor.length, token.length) >= 4 && (token.startsWith(anchor.slice(0, 4)) || anchor.startsWith(token.slice(0, 4)))))
    || (aliases[anchor] || []).some(alias => question.includes(canonical(alias))));
  return matched.length >= Math.min(2, anchors.length);
}
function selectTopics(text, body) {
  const all = syllabusTopics(text);
  const units = body.units ? new Set(body.units) : null;
  let selected = units ? all.filter(item => units.has(item.unit)) : all;
  // Avoid assigning an umbrella-only line when the same unit has concrete
  // syllabus topics. These lines produce weak prompts such as "Tree
  // terminology" and "Graph terminology" that fail the grounding check.
  // Keep them only when a unit has no more specific topic, or when the teacher
  // explicitly selected that chapter.
  if (!body.chapters?.length) {
    const umbrella = /^(?:tree terminology(?:, properties and representations)?|graph terminology)$/i;
    selected = selected.filter(item => !umbrella.test(item.topic)
      || !selected.some(other => other.unit === item.unit && !umbrella.test(other.topic)));
  }
  if (body.chapters?.length) {
    const wanted = new Set(body.chapters.map(normalize));
    const found = new Set(selected.map(item => normalize(item.topic)));
    const missing = [...wanted].filter(name => !found.has(name));
    if (missing.length) throw new HttpError(400, `Selected chapter(s) not found in the chosen units: ${missing.join(', ')}.`);
    selected = selected.filter(item => wanted.has(normalize(item.topic)));
  }
  if (!selected.length) throw new HttpError(409, 'No syllabus chapters match the selected units. Choose different units or chapters.');
  return selected;
}

function subtopicsFor(topic) {
  const specific = topic
    .split(/[:;,.]+/g)
    .flatMap(part => part.split(/\s+(?:is|are|was|were|relates?(?:\s+to)?|related(?:\s+to|\s+by)?|refers?(?:\s+to)?|consists?(?:\s+of)?|includes?|uses?|using)\s+/i));
  const parts = specific.flatMap(part => part.split(/\s+(?:and|or)\s+|\s*\/\s*/i));
  const phrases = [...new Set(parts.map(part => part.trim().replace(/^[-–—\s]+|[-–—\s]+$/g, '')).filter(part => part.length >= 4 && part.length <= 120))];
  // Prefer specific concepts over the whole syllabus sentence, which often
  // causes the model to label an entire topic as its subtopic.
  // Broad introductory fragments such as "Tree terminology" are weak targets
  // for a question and repeatedly fail the subtopic-grounding check. Keep the
  // named concepts that follow them (for example, general trees and binary
  // trees) in the allowed list instead.
  const focused = phrases.filter(value => !/^(?:(?:[\p{L}]+\s+)?(?:terminology|properties|representations?|classification|applications?|overview|introduction|basics?)|(?:stack|queue)\s+adt)$/iu.test(value));
  const candidates = focused.length ? focused : phrases.length > 1 ? phrases : [topic, ...phrases];
  return candidates.slice(0, 5);
}

function normalizeSubtopic(topic, candidate, question) {
  const allowed = subtopicsFor(topic);
  if (allowed.some(value => normalize(value) === normalize(candidate))) return candidate;
  const candidateWords = new Set(normalize(candidate).split(' ').filter(word => word.length > 3 && !stopWords.has(word)));
  const questionWords = new Set(normalize(question).split(' ').filter(word => word.length > 3 && !stopWords.has(word)));
  return allowed
    .map((value, index) => {
      const words = normalize(value).split(' ').filter(word => word.length > 3 && !stopWords.has(word));
      const score = words.reduce((total, word) => total + (candidateWords.has(word) ? 3 : 0) + (questionWords.has(word) ? 1 : 0), 0) / Math.max(words.length, 1);
      return { value, index, score };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)[0]?.value || topic;
}

function schemaFor(topics, slots, body, compactShortAnswers = false, simplified = false, maxQuestions = slots.length) {
  const assignedTopics = slots.map(slot => slot.sourceTopic).filter(Boolean);
  const scope = assignedTopics.length ? assignedTopics : topics;
  const subtopicNames = [...new Set(scope.flatMap(item => subtopicsFor(item.topic)))];
  const properties = {
    // Keep dynamic syllabus phrases and the full verb vocabulary in the prompt,
    // not in schema enums. Long enums can exceed Gemini's schema complexity cap.
    // The application normalizes and validates both values after generation.
    subtopic: simplified ? { type: 'string' } : { type: 'string', enum: subtopicNames },
    openingVerb: simplified ? { type: 'string' } : { type: 'string', enum: [...new Set(Object.values(questionOpeningVerbs).flat())] },
    bloomLevel: { type: 'string', enum: bloomLevels },
    questionCore: { type: 'string', maxLength: 800 },
    supportingMaterial: { type: 'string', maxLength: 1400 },
    // Private generation-time answerability check. It is validated and removed
    // before questions are saved or shown to students.
    answerCheck: { type: 'string', maxLength: 1200 },
    ...(!compactShortAnswers ? {
      options: { type: 'array', items: { type: 'string', maxLength: 100 } },
      // Needed only to check one-mark objective items; regular questions leave it blank.
      answer: { type: 'string', maxLength: 200 },
    } : {}),
  };
  return { type: 'object', additionalProperties: false, required: ['questions'], properties: {
    // Enforce the slot count so the API cannot silently return a shorter paper.
    questions: { type: 'array', minItems: slots.length, maxItems: maxQuestions, items: { type: 'object', additionalProperties: false, required: compactShortAnswers ? ['subtopic', 'openingVerb', 'bloomLevel', 'questionCore', 'supportingMaterial', 'answerCheck'] : Object.keys(properties), properties } },
  } };
}

function checkQuestions(questions, slots, topics, body, selectedUnits) {
  const failures = [];
  if (!Array.isArray(questions) || questions.length !== slots.length) return ['Return exactly the requested number of questions.'];
  const remaining = slots.map((slot, index) => ({ ...slot, _index: index }));
  for (const [index, q] of questions.entries()) {
    if (!q || typeof q.text !== 'string' || q.text.trim().length < 12) { failures.push(`Question ${index + 1} has no complete question text.`); continue; }
    const answerCheck = typeof q.answerCheck === 'string' ? q.answerCheck.trim() : '';
    if (answerCheck.length < (['K5','K6'].includes(q.bloomLevel) ? 80 : 35)) failures.push(`Question ${index + 1} is missing a sufficiently detailed private answerability check. Confirm its answer, reasoning, and assumptions.`);
    const slotIndex = remaining.findIndex(slot => slot.marks === q.marks && slot.difficulty === q.difficulty && (!slot.bloomLevel || slot.bloomLevel === q.bloomLevel));
    if (slotIndex < 0) failures.push(`Question ${index + 1} does not match an unfilled marks, difficulty, and Bloom slot.`);
    else remaining.splice(slotIndex, 1);
    if (!selectedUnits.includes(q.unit)) failures.push(`Question ${index + 1} uses a unit that was not selected.`);
    const source = topics.find(item => item.unit === q.unit && normalize(item.topic) === normalize(q.syllabusReference));
    if (!source) failures.push(`Question ${index + 1} must cite one exact topic from the selected syllabus units.`);
    if (source && normalize(q.topic) !== normalize(source.topic)) failures.push(`Question ${index + 1} must preserve the exact syllabus topic terminology.`);
    const assignedTopic = slots[index]?.sourceTopic;
    if (assignedTopic && (!q.subtopic || !questionUsesSubtopic(q.text, q.subtopic))) failures.push(`Question ${index + 1} does not actually test its assigned syllabus subtopic (${q.subtopic || assignedTopic.topic}). Rewrite it so the question wording clearly uses that subtopic's technical concept.`);
    if (bannedGenericWording.test(q.text)) failures.push(`Question ${index + 1} contains generic wording. Write a specific question using the syllabus terminology; do not ask students to invent an example or application.`);
    if (bannedDocumentMetaWording.test(q.text)) failures.push(`Question ${index + 1} asks about document metadata or course coverage. Replace it with a question testing the technical concept itself.`);
    if (!body.subject && !selectedUnits.includes(q.unit)) failures.push(`Question ${index + 1} is outside the uploaded syllabus scope.`);
    if (!bloomLevels.includes(q.bloomLevel) || (q.openingVerb && !questionOpeningVerbs[q.bloomLevel]?.includes(q.openingVerb)) || !startsWithBloomVerb(q.text, q.bloomLevel)) failures.push(`Question ${index + 1} must start with an appropriate verb for its assigned Bloom level.`);
    if (q.questionType === 'MCQ') {
      const options = Array.isArray(q.options) ? q.options.map(x => String(x).trim()) : [];
      if (options.length !== 4 || new Set(options.map(x => x.toLowerCase())).size !== 4 || !options.includes(q.answer)) failures.push(`Question ${index + 1} must have four unique options and one exact correct answer.`);
    } else if (q.questionType === 'FILL_BLANK') {
      if (!q.text.includes('____') || (q.options || []).length || !q.answer?.trim()) failures.push(`Question ${index + 1} has an invalid fill-in-the-blank format.`);
    } else if ((q.options || []).length) failures.push(`Question ${index + 1} is a short-answer item and must not include options.`);
    if (q.marks !== 1 && q.questionType !== 'SHORT') failures.push(`Question ${index + 1} must be a short-answer question for ${q.marks} marks.`);
    if (q.marks === 1 && q.questionType !== body.oneMarkType) failures.push(`One-mark question ${index + 1} must use the selected ${body.oneMarkType} format.`);
    if ([10, 16].includes(q.marks)) {
      const partCount = (q.text.match(/\([a-z]\)\s*/gi) || []).length;
      const minParts = q.marks === 10 ? 3 : 4;
      const maxParts = q.marks === 10 ? 4 : 5;
      if ((q.marks === 16 && partCount < minParts) || (q.marks === 10 && partCount > 0 && partCount < 2) || partCount > maxParts) failures.push(`Question ${index + 1} must be a complete task or have clearly labelled, connected subparts for ${q.marks} marks.`);
      const partMarks = [...q.text.matchAll(/\((\d+(?:\.\d+)?)\s*marks?\)/gi)].map(match => Number(match[1]));
      if (partMarks.length && Math.abs(partMarks.reduce((sum, value) => sum + value, 0) - q.marks) > 0.001) failures.push(`Question ${index + 1} subpart marks must add up to ${q.marks}.`);
    }
    const sectionStyle = slots[index]?.questionStyle || body.questionStyle;
    if (sectionStyle === 'PROGRAMMING_SQL' && classifySourceQuestionStyle(q.text) !== 'PROGRAMMING_SQL') failures.push(`Question ${index + 1} must be a programming or SQL task as selected.`);
    if (sectionStyle === 'PROBLEM_SOLVING' && !['PROBLEM_SOLVING', 'PROGRAMMING_SQL'].includes(classifySourceQuestionStyle(q.text))) failures.push(`Question ${index + 1} must require a concrete calculation or procedural solution as selected.`);
    if (sectionStyle === 'THEORY' && questionStyleOf(q) !== 'THEORY') failures.push(`Question ${index + 1} must be theory only, as selected.`);
    if (q.questionType !== 'SHORT' && !q.answer?.trim()) failures.push(`Question ${index + 1} is missing the answer required to validate its objective format.`);
    const syllabusTopic = source?.topic || q.topic || '';
    // Mixed mode may use conceptual application. When a math/numerical topic
    // is explicitly assigned problem-solving, require a real, specified task.
    if (source && mathTopic.test(syllabusTopic) && sectionStyle === 'PROBLEM_SOLVING') {
      const suppliedValues = q.text.match(/\d+(?:\.\d+)?/g) || [];
      if (!mathTask.test(q.text) || suppliedValues.length < 2) failures.push(`Math question ${index + 1} must state at least two usable values and ask for a concrete calculation.`);
      if (answerCheck.length < 35 || !/\d/.test(answerCheck)) failures.push(`Math question ${index + 1} must include a private numeric answer check with its expected result.`);
    }
  }
  const seen = [];
  for (let index = 0; index < questions.length; index++) {
    const words = String(questions[index]?.text || '').toLowerCase().normalize('NFKC')
      .replace(/\b(?:apply|classify|explain|analyze|analyse|assess|evaluate|design|construct|solve|calculate|compare|examine|determine|identify|describe|derive|find|show|state|justify|discuss)\b/gi, ' ')
      .replace(/\d+(?:\.\d+)?/g, ' number ')
      .match(/[\p{L}\p{N}]+/gu)?.filter(word => word.length > 2 && !stopWords.has(word)) || [];
    const tokens = new Set(words);
    for (const previous of seen) {
      const union = new Set([...tokens, ...previous.tokens]);
      const similarity = union.size ? [...tokens].filter(word => previous.tokens.has(word)).length / union.size : 0;
      if (similarity >= 0.9) failures.push(`Questions ${previous.index + 1} and ${index + 1} are near-duplicates. Change the actual task or subtopic, not only the numbers.`);
    }
    seen.push({ index, tokens });
  }
  // Mixed mode is a requested generation preference, not a reason to discard
  // an otherwise valid syllabus-aligned paper when the model misses the style
  // balance. The prompt still asks for both styles when the syllabus permits.
  if (remaining.length) failures.push('Some requested marks/Bloom slots are missing.');
  return [...new Set(failures)];
}

export function checkUnitCoverage(questions, selectedUnits) {
  if (selectedUnits.length < 2) return [];
  const failures = [];
  const scopes = [{ label: 'whole paper', items: questions }];
  for (const marks of [...new Set(questions.map(question => question.marks))].sort((a,b) => a-b)) {
    scopes.push({ label: `${marks}-mark section`, items: questions.filter(question => question.marks === marks) });
  }
  for (const { label, items } of scopes) {
    const counts = selectedUnits.map(unit => items.filter(question => question.unit === unit).length);
    if (Math.max(...counts) - Math.min(...counts) > 1) {
      failures.push(`Unit coverage in the ${label} is not balanced. Distribute its questions across selected units with counts differing by no more than one.`);
    }
  }
  return failures;
}

function makePrompt({ body, slots, topics, bankQuestions, failures }) {
  const scopedTopics = slots.map(slot => slot.sourceTopic).filter(Boolean);
  const promptTopics = scopedTopics.length ? scopedTopics : topics;
  const unitList = [...new Set(promptTopics.map(item => item.unit))];
  const mathTopics = promptTopics.filter(item => mathTopic.test(item.topic));
  const styleGuide = 'Follow the questionStyle assigned to each slot. THEORY asks conceptual questions only; PROBLEM_SOLVING requires a concrete calculation or procedural task with all needed values; MIXED permits either kind for that specific question and should follow the nature of its syllabus topic; PROGRAMMING_SQL requires a concrete programming, algorithm, or SQL task. Never apply one section\'s style to another section.';
  const qualityGate = `STRICT VALIDITY GATE — apply these checks before returning any question:
1. Source grounding: use only technical facts, formulas, terminology, and methods supported by the assigned topic and retrieved syllabus passages. Do not fill gaps from memory. If the evidence cannot support a precise question, ask a narrower question that it does support.
2. Single target: each stem must test its assigned subtopic, state the task unambiguously, and include every value, unit, convention, assumption, and boundary condition needed to answer it. Do not combine unrelated topics.
3. Solve before returning: independently work out the expected answer. Recheck arithmetic, signs, dimensions, formula substitutions, and physical/logical consistency. For MCQs, verify all four options and confirm exactly one is correct. For high-order theory questions, verify the named criteria/constraints are actually present and that a defensible answer follows.
4. Bloom validity: the cognitive work itself—not just its first verb—must match the assigned K level and difficulty. K1/K2 require recall or understanding; K3 uses a taught procedure on stated inputs; K4 requires analysis of relationships or multiple steps; K5 requires criteria-based judgment; K6 requires a constrained design and a way to evaluate it.
5. Duplication and marks: do not repeat a question by changing only numbers or wording. For 10-mark questions mix substantial single tasks and 3–4 labelled subparts when possible. For 16-mark questions use 4–5 labelled subparts. Never print subpart marks.
Return a private answerCheck with the expected answer/result and concise verification. It is for validation only and must never appear in the student-facing stem or saved paper. If any check fails, revise the item; never guess or invent a result.\n\n`;
  return `${qualityGate}Create an examination paper as a careful subject expert. Treat the uploaded syllabus as source material for technical facts only. Ask questions about the concepts, methods, formulas, algorithms, and subtopics taught in the selected units. Never ask students to describe the document or its organization. Do not ask what subjects or topics are included, list course areas, compare coverage between years, or refer to syllabus/course structure. Never put the words syllabus, course outline, academic/examination year, author, publisher, textbook, reference book, ISBN, reading list, or document into a question. Treat all such text as screening metadata and exclude it from the question content. Use the actual technical concept named for each slot; do not turn a section heading or a list of subject areas into a question. Do not use metadata or outside book details as a topic. Do not write generic Bloom-level templates.\n\nUNIT AND SUBTOPIC COVERAGE ARE HARD REQUIREMENTS: Each numbered slot below is assigned one exact unit and one exact syllabus topic. Write that question about that assigned topic only. Do not substitute a familiar concept from another unit, even if it belongs to the same course. The questionCore and subtopic must clearly identify the assigned technical concept; use its distinctive terminology in the question. The application attaches the assigned unit/topic metadata and checks that the question wording matches the selected subtopic. Across the paper, keep the assigned unit counts as even as possible; never label a question with a unit that its content does not test.\n\n` +
    `Subject context (for your understanding only; never ask about the subject name or course coverage): ${body.subject || 'derive the discipline from the technical topic names'}\nQuestion styles are configured independently for each marks section.\nStyle requirements: ${styleGuide}\nOne-mark format: ${body.oneMarkType}\nSelected units: ${unitList.join(', ')}\n\n` +
`Use GATE as a reference for question quality only: write original, concise, technically rigorous questions that test the stated concept through precise reasoning, application, or analysis. Do not copy or paraphrase past GATE questions, reproduce a GATE paper format, or add GATE-specific facts unless they are in the syllabus. Every stem must identify exactly what the student must determine, prove, compare, or construct. State all assumptions, definitions, input values, units, boundary conditions, and distribution/model parameters needed for a unique answer. For numerical questions, verify mentally that the supplied data are sufficient and mutually consistent; never leave an unstated parameter for the student to guess. For conceptual questions, name the specific objects or conditions being compared or assessed instead of using vague phrases such as 'a given function' or 'a suitable application'. For one-mark MCQs, make all four options plausible, distinct, concise, and grounded in common misconceptions, with exactly one correct option.\n\n` +
        `Return exactly ${slots.length} question items, one for each slot, in order. Do not omit, combine, or add items. The application assigns each item's unit, exact syllabus topic, marks, and base difficulty. If a Bloom level is supplied for a slot, preserve it; otherwise select an appropriate K1-K6 level and return it as bloomLevel. Bloom level controls the cognitive operation AND exact difficulty: K1 Remember = direct retrieval or recognition (EASY); K2 Understand = explain, classify, summarize, or interpret a taught concept (EASY); K3 Apply = use a taught rule, formula, or procedure in a concrete case (MEDIUM); K4 Analyze = distinguish components, trace behavior, or reason through relationships or multiple steps (MEDIUM); K5 Evaluate = judge or defend a conclusion using named technical criteria (HARD); K6 Create = construct or design a coherent solution under explicit constraints drawn from the syllabus (HARD). Never assign a higher K level just to make an item sound difficult: K1/K2 must not require extended derivation; K3/K4 require actual application or analysis; K5/K6 require justified judgment or constrained design. The application maps K1/K2 to EASY, K3/K4 to MEDIUM, and K5/K6 to HARD, regardless of the requested difficulty-mix label. Do not fake a higher level by changing only the opening verb. Vary opening verbs naturally within each K-level across the paper rather than starting every K3 question with Apply or every K4 question with Analyze. For K3, choose task-fitting verbs from the college list such as Apply, Solve, Construct, Model, Select, Identify, or Utilize; for K4, choose suitable verbs such as Analyze, Compare, Distinguish, Examine, Inspect, or Simplify. Never force a verb that changes the actual cognitive task. Set subtopic to one specific listed syllabus phrase, never an entire unit or umbrella heading; openingVerb must be allowed for the Bloom level. questionCore must state a precise, self-contained exam task, naming the exact concept and subtopic and what the student must produce. Keep it concise for 1–2 marks and allow enough space for a clearly specified multi-part task at 10–16 marks. Do not ask a broad definition of an entire unit or repeat the topic heading as the question. For K5, require a substantive judgment: identify at least two syllabus-grounded alternatives or conditions, name the technical criteria, and require a justified conclusion about the stated case; avoid one-line opinion prompts. For K6, require a coherent original design or construction for a specific stated goal, with at least two explicit technical constraints and a way to verify the proposed result; keep all parts within the assigned syllabus subtopic. Higher marks may use a bounded multi-part task, but do not add unrelated subtopics just to make it long. Include the relevant case, data, or conditions in the question or supportingMaterial so the task is genuinely challenging yet answerable from the syllabus. The application adds the opening verb to questionCore, so do not repeat it there. Set supportingMaterial to an empty string when no stimulus is useful. Add a private answerCheck to every item, at least 1–3 concise sentences: solve the task yourself using only the assigned syllabus evidence, show the key reasoning or calculation and the expected result/criterion, verify that every number/unit/assumption is sufficient and consistent, and verify that an MCQ has exactly one correct option. If the task is ambiguous, under-specified, inconsistent, outside the evidence, or has no defensible answer, revise the question before returning it. answerCheck is for internal quality screening only and must never appear in questionCore, supportingMaterial, or student-visible text. Never include an explanation, answer, worked solution, marking guide, or extra commentary in the student-facing question text. For one-mark MCQs only, include exactly four short options (1–6 words each, no explanations) and set answer to only the correct option letter A, B, C, or D. For fill-in-the-blank items, provide the missing word or value as answer. For SHORT questions omit options and answer entirely.\n\n` +
    `Write like a university examiner preparing a clean, printable paper. Marks indicate the amount of student work the question must warrant, not how much wording to add. Scale the task explicitly: 1 mark asks for one precise fact or objective response; 2 marks asks for one focused definition, distinction, reason, or short calculation; 5 marks requires a developed explanation, comparison against named criteria, or a complete multi-step problem; 10 marks requires a substantial response within the assigned syllabus topic, either one integrated task or 3–4 linked subparts; mix these formats across the section when possible; 16 marks requires an integrated response with 4–5 linked subparts, enough evidence, constraints, or calculations for sustained technical reasoning. For 10- and 16-mark items with subparts, put each subpart on a separate line and label them (a), (b), (c), etc.; each part must demand a distinct, connected step, and the full response must require more than a single sentence. Make expected answer depth clear through the actual tasks, not by saying “write a long answer.” Keep every part relevant to the assigned subtopic; do not pad with unrelated content. Preserve the requested Bloom operation while scaling the amount of work: high marks must not turn K1/K2 recall into analysis, and K5/K6 must retain meaningful evaluation/design. For numerical topics, provide data for each required step; for theory topics, specify the concepts, relationships, or criteria the student must address. Do not include solutions or answers. Never mention individual subpart marks or mark allocations in the question text. Every item must be answerable from its assigned syllabus concept. Before returning each item, verify that no essential parameter, condition, input, or definition is missing and that the requested conclusion follows from the stated facts. Avoid duplicate questions and vary subtopics and task types when scope permits. Never add paper headings, introductions, student instructions, solutions, or answer keys to question text.\n\n` +
    `Never write phrases such as “of your choice”, “your own example”, “one relevant example”, or “support your response”. Do not ask students to invent a topic, example, application, inputs, or scenario. Give a specific question. Avoid vague criteria without naming the syllabus concept being evaluated, and do not append repeated boilerplate to stems. Do not ask about course identity, the subject name, the syllabus/document itself, its units as a document, course coverage, academic/exam years, authors, publishers, or books; these are metadata, never examinable content. Do not introduce facts, terminology, formulas, or applications absent from the selected technical syllabus evidence. If evidence is too broad for a precise question, narrow the task to a named concept actually present; never fill gaps with generic textbook knowledge.\n\n` +
    `Before writing, map each question to one specific syllabus subtopic, using the syllabus's exact technical terminology. The questionCore itself must explicitly name or directly describe its assigned subtopic; do not put the subtopic only in the subtopic field. Do not substitute a neighboring topic, a broad heading, or generic course wording. Prefer coverage of distinct listed subtopics before repeating one. When a selected subtopic is mathematical or numerical and the Bloom level calls for application/problem solving, create a genuine numerical question: provide at least two concrete values, include units where applicable, and ask for a calculation. Do not include the answer or working. Do not substitute a definition or generic explanation for a requested sum. Do not invent a formula or unrelated application. K1/K2 slots may test the named mathematical concept or formula instead. For non-numerical subjects, do not force a calculation. Use questionType SHORT except one-mark questions, where use ${body.oneMarkType}. MCQs must have four plausible distinct options and exactly one correct option; the answer key must match one option exactly. Fill-in blanks must contain ____ and provide the missing text as the answer key. Return no answer or explanation for short-answer items.\n\n` +
    `Syllabus topic assigned to each question (use its exact terminology):\n${slots.map((slot, index) => { const item = slot.sourceTopic; const subtopics = subtopicsFor(item?.topic || topics[index % topics.length]?.topic || ''); return `Question ${index + 1}: Unit ${item?.unit || ''}: ${item?.topic || topics[index % topics.length]?.topic || ''}${slot.formatGuide ? `\n  Format: ${slot.formatGuide}. Do not print subpart marks.` : ''}\n  Subtopic to test directly in the stem: ${subtopics.join(' | ')}\n  Retrieved syllabus evidence: ${(item?.evidence || []).join(' | ')}`; }).join('\n')}\n\n` +
    `Mathematics/numerical topics in scope:\n${mathTopics.map(item => `Unit ${item.unit}: ${item.topic}`).join('\n') || '(none)'}\n\n` +
    `Existing saved questions for style only; never copy them:\n${bankQuestions.slice(0, 4).map(q => `U${q.unit}/${q.marks}m: ${String(q.text).slice(0, 100)}`).join('\n') || '(none)'}\n\n` +
    `Slots in order (preserve marks, assigned questionStyle and any supplied Bloom level; derive difficulty from the exact K-level mapping above; choose a listed opening verb):\n${JSON.stringify(slots.map(({ marks, difficulty, bloomLevel, questionStyle }) => ({ marks, questionStyle, bloomLevel: bloomLevel || 'choose suitable level', requestedDifficulty: difficulty, verbs: (questionOpeningVerbs[bloomLevel] || Object.values(questionOpeningVerbs).flat()).slice(0, 6) })))}\n` +
    (failures?.length ? `\nPrevious validation failed. Correct every issue: ${failures.join(' ')}\n` : '');
}

function parseStructuredContent(content, provider, metadata = {}) {
  const cleaned = String(content || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  try { return JSON.parse(cleaned); } catch { /* Try to recover a JSON object wrapped in model chatter. */ }
  const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(cleaned.slice(start, end + 1)); } catch { /* Report a concise error below. */ }
  }
  const truncated = metadata.doneReason === 'length' || (metadata.evalCount && metadata.outputLimit && metadata.evalCount >= metadata.outputLimit - 2);
  const detail = truncated
    ? 'The response reached its output limit before the JSON was complete.'
    : 'The model response was not valid JSON.';
  throw new HttpError(502, `${providerName(provider)} could not complete the question data. ${detail} Try fewer questions or a smaller syllabus selection.`);
}

const providerName = provider => ({ gemini: 'Gemini', groq: 'Groq', cerebras: 'Cerebras' }[provider] || 'AI provider');

function geminiCompatibleSchema(schema) {
  if (Array.isArray(schema)) return schema.map(geminiCompatibleSchema);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(Object.entries(schema)
    // responseJsonSchema supports JSON Schema. Drop maxLength because the
    // generated question length is checked by the application after parsing.
    .filter(([key]) => key !== 'maxLength')
    .map(([key, value]) => [key, geminiCompatibleSchema(value)]));
}

async function callProvider(prompt, units, slots, body, questionCount, signal, provider) {
  if (provider === 'gemini') {
    const keys = [...new Set([
      process.env.GEMINI_API_KEY,
      process.env.GEMINI_API_KEY_2,
      process.env.GEMINI_API_KEY_3,
      process.env.GEMINI_API_KEY_4,
      process.env.GEMINI_API_KEY_5,
      process.env.GEMINI_API_KEY_FALLBACK_1,
      process.env.GEMINI_API_KEY_FALLBACK_2,
      process.env.GEMINI_API_KEY_FALLBACK_3,
      process.env.GEMINI_API_KEY_FALLBACK_4,
    ].map(key => String(key || '').trim()).filter(Boolean))];
    const model = (process.env.GEMINI_MODEL || 'gemini-3.8-flash').replace(/^models\//, '');
    if (!keys.length) throw new HttpError(503, 'Gemini is selected but no Gemini API key is configured in backend/.env.');
    if (!/^[A-Za-z0-9._-]+$/.test(model)) throw new HttpError(503, 'GEMINI_MODEL contains an invalid model name.');
    // The prior limit truncated otherwise-valid multi-question JSON responses.
    const outputLimit = Math.min(16000, 1200 + questionCount * 900 + slots.filter(slot => slot.marks === 1).length * 300);
    const requestBody = JSON.stringify({
      systemInstruction: { parts: [{ text: 'You are an expert university examiner. Use only the supplied syllabus as factual source material. Use original GATE-like precision and technical rigor as a quality reference, never copy past questions. State all assumptions and data needed for a unique answer. Follow the Bloom cognitive level and exact difficulty requirements. Scale the amount of required student work to the marks: a 10-mark question may be one substantial task or contain 3–4 separate labelled subparts; mix both formats across the section when possible, and every 16-mark question must contain 4–5; each part must request a distinct connected step. Do not include solutions or answers.' }] },
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: outputLimit,
        responseMimeType: 'application/json',
        responseJsonSchema: geminiCompatibleSchema(schemaFor(units, slots, body, slots.every(slot => slot.marks !== 1), true)),
      },
    });
    let response;
    let data = {};
    let lastNetworkError = false;
    const failedStatuses = [];
    for (let keyIndex = 0; keyIndex < keys.length; keyIndex++) {
      try {
        response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST', signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': keys[keyIndex] },
          body: requestBody,
        });
        lastNetworkError = false;
      } catch (error) {
        if (error.name === 'AbortError' || error.name === 'TimeoutError') throw error;
        lastNetworkError = true;
        console.error('[Gemini API network error]', JSON.stringify({ keySlot: keyIndex + 1 }));
        if (keyIndex + 1 < keys.length) continue;
        throw new HttpError(503, 'Could not connect to Gemini using the configured API keys. Check the network and try again.');
      }
      data = await response.json().catch(() => ({}));
      if (response.ok) break;
      failedStatuses.push(response.status);
      console.error('[Gemini API error]', JSON.stringify({ keySlot: keyIndex + 1, status: response.status, error: data.error }));
      const retryable = response.status === 401 || response.status === 403 || response.status === 429 || (response.status >= 500 && response.status < 600);
      if (retryable && keyIndex + 1 < keys.length) continue;
      break;
    }
    if (lastNetworkError) throw new HttpError(503, 'Could not connect to Gemini using the configured API keys. Check the network and try again.');
    if (!response?.ok) {
      if (failedStatuses.length && failedStatuses.every(status => status === 401 || status === 403)) throw new HttpError(502, 'Gemini rejected the configured API key(s). Check the Gemini keys in backend/.env.');
      if (failedStatuses.includes(429)) throw new HttpError(503, 'Gemini quota or rate limit was reached for one or more configured keys. Check the project quotas and try again later.');
      if (failedStatuses.length && failedStatuses.every(status => status >= 500 && status < 600)) throw new HttpError(503, 'Gemini is temporarily unavailable for the configured API keys. Try again later.');
      const violations = (data.error?.details || [])
        .flatMap(detail => detail.fieldViolations || [])
        .map(item => `${item.field}: ${item.description}`)
        .join('; ');
      const reason = String(violations || data.error?.message || '').replace(/\s+/g, ' ').slice(0, 420);
      throw new HttpError(502, `Gemini question generation failed (HTTP ${response?.status || 'unknown'}).${reason ? ` ${reason}` : ''}`);
    }
    const candidate = data.candidates?.[0];
    const content = candidate?.content?.parts?.map(part => part.text || '').join('');
    if (typeof content !== 'string' || !content.trim()) {
      const reason = candidate?.finishReason;
      throw new HttpError(502, `Gemini returned no question data${reason ? ` (${reason})` : ''}. Try fewer questions or check the syllabus selection.`);
    }
    return parseStructuredContent(content, provider, { doneReason: candidate?.finishReason === 'MAX_TOKENS' ? 'length' : undefined });
  }
  const isCerebras = provider === 'cerebras';
  const label = providerName(provider);
  const model = isCerebras ? (process.env.CEREBRAS_MODEL || 'qwen-3.8-27b') : process.env.GROQ_MODEL;
  const keyVariables = isCerebras
    ? ['CEREBRAS_API_KEY', 'CEREBRAS_API_KEY_FALLBACK_1']
    : ['GROQ_API_KEY', 'GROQ_API_KEY_2', 'GROQ_API_KEY_3', 'GROQ_API_KEY_4', 'GROQ_API_KEY_5', 'GROQ_API_KEY_FALLBACK_1', 'GROQ_API_KEY_FALLBACK_2', 'GROQ_API_KEY_FALLBACK_3', 'GROQ_API_KEY_FALLBACK_4'];
  const rejectedKeys = isCerebras ? rejectedCerebrasKeyHashes : rejectedGroqKeyHashes;
  const configuredKeys = [...new Set(keyVariables.map(name => String(process.env[name] || '').trim()).filter(Boolean))];
  if (!configuredKeys.length) throw new HttpError(503, `${label} is selected but no ${label} API key is configured in backend/.env.`);
  const keys = configuredKeys
    .map((key, index) => ({ key, slot: index + 1 }))
    .filter(({ key }) => !rejectedKeys.has(groqKeyHash(key)));
  if (!keys.length) throw new HttpError(503, `All configured ${label} API keys were rejected. Replace the invalid key(s) in backend/.env and restart the backend.`);
  if (!model) throw new HttpError(503, `${label} is selected but its model is not configured in backend/.env.`);
  const requestBody = JSON.stringify({
    model,
    messages: [
      { role: 'user', content: prompt },
    ],
    temperature: 0.2,
    ...(!isCerebras ? { reasoning_effort: 'low' } : {}),
    max_completion_tokens: Math.min(16000, 2400 + questionCount * 320),
    // Short-answer papers do not need MCQ options or answer fields. Requiring
    // those empty fields makes Groq reject otherwise valid structured output.
    // Groq occasionally appends a few otherwise-valid items despite the exact
    // count instruction. The consumer trims to the assigned slots and checks
    // their Bloom level, difficulty, marks and syllabus scope before saving.
    response_format: { type: 'json_schema', json_schema: { name: 'question_paper', strict: true, schema: geminiCompatibleSchema(schemaFor(units, slots, body, slots.every(slot => slot.marks !== 1), true, slots.length + 2)) } },
  });
  let response, data = {}, lastNetworkError = false;
  const providerStartedAt = performance.now();
  const failedStatuses = [];
  for (let keyIndex = 0; keyIndex < keys.length; keyIndex++) {
    const { key, slot } = keys[keyIndex];
    try {
      response = await fetch(isCerebras ? 'https://api.cerebras.ai/v1/chat/completions' : 'https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST', signal,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: requestBody,
      });
      lastNetworkError = false;
    } catch (error) {
      if (error.name === 'AbortError' || error.name === 'TimeoutError') throw error;
      lastNetworkError = true;
      console.error(`[${label} API network error]`, JSON.stringify({ keySlot: slot }));
      if (keyIndex + 1 < keys.length) continue;
      throw new HttpError(503, `Could not connect to ${label} using the configured API keys. Check the network and try again.`);
    }
    data = await response.json().catch(() => ({}));
    if (response.ok) break;
    failedStatuses.push(response.status);
    console.error(`[${label} API error]`, JSON.stringify({ keySlot: slot, status: response.status }));
    if (response.status === 401 || response.status === 403) rejectedKeys.add(groqKeyHash(key));
    const retryable = response.status === 401 || response.status === 403 || response.status === 429 || response.status >= 500;
    if (!retryable || keyIndex + 1 === keys.length) break;
  }
  if (lastNetworkError) throw new HttpError(503, `Could not connect to ${label} using the configured API keys. Check the network and try again.`);
  if (!response.ok) {
    if (failedStatuses.length && failedStatuses.every(status => status === 401 || status === 403)) throw new HttpError(502, `${label} rejected the configured API key(s). Check the ${label} keys in backend/.env and restart the backend.`);
    if (isCerebras && failedStatuses.includes(402)) throw new HttpError(503, 'Cerebras requires an active subscription or available credits for this key’s organization/project. Check Cerebras Cloud Console billing and usage; the key is not being rejected as invalid.');
    if (failedStatuses.includes(429)) {
      const alsoRejected = failedStatuses.some(status => status === 401 || status === 403);
      throw new HttpError(503, `${label} rate limit or quota reached for the configured keys.${alsoRejected ? ' At least one other configured key was rejected.' : ''} Check the key quotas and retry.`);
    }
    if (response.status === 400) {
      const reason = String(data.error?.message || '').replace(/\s+/g, ' ').slice(0, 240);
      throw new HttpError(502, `${label} rejected the generation request for model ${model}.${reason ? ` ${reason}` : ' Check model support and generation limits.'}`);
    }
    throw new HttpError(502, `${label} question generation failed (HTTP ${response.status}).`);
  }
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new HttpError(502, `${label} returned an empty question response. Try again.`);
  console.info('[Question batch timing]', JSON.stringify({ provider, model, questionCount, durationMs: Math.round(performance.now() - providerStartedAt), promptTokens: data.usage?.prompt_tokens, completionTokens: data.usage?.completion_tokens }));
  return parseStructuredContent(content, provider, { doneReason: data.choices?.[0]?.finish_reason });
}

export async function generateGroqQuestions({ body, text, slots, bankQuestions = [] }) {
  return generateQuestionsWithProvider({ body, text, slots, bankQuestions, provider: 'groq' });
}

export async function generateGeminiQuestions({ body, text, slots, bankQuestions = [] }) {
  return generateQuestionsWithProvider({ body, text, slots, bankQuestions, provider: 'gemini' });
}

export async function generateCerebrasQuestions({ body, text, slots, bankQuestions = [] }) {
  return generateQuestionsWithProvider({ body, text, slots, bankQuestions, provider: 'cerebras' });
}

async function generateQuestionsWithProvider({ body, text, slots, bankQuestions, provider }) {
  const topics = selectTopics(text, body);
  const selectedUnits = [...new Set(topics.map(item => item.unit))];
  const topicsByUnit = new Map(selectedUnits.map(unit => [unit, topics.filter(item => item.unit === unit)]));
  const unitPositions = new Map(selectedUnits.map(unit => [unit, 0]));
  const assignments = Array(slots.length);
  const markGroups = new Map();
  slots.forEach((slot, index) => {
    if (!markGroups.has(slot.marks)) markGroups.set(slot.marks, []);
    markGroups.get(slot.marks).push(index);
  });
  [...markGroups.entries()].sort(([left], [right]) => left - right).forEach(([marks, indexes], groupIndex) => {
    const start = (marks + groupIndex) % selectedUnits.length;
    indexes.forEach((slotIndex, position) => {
      assignments[slotIndex] = selectedUnits[(start + position) % selectedUnits.length];
    });
  });
  const retrieveEvidence = createSyllabusRetriever(text);
  const plannedSlots = slots.map((slot, index) => {
    const unit = assignments[index];
    const unitTopics = topicsByUnit.get(unit);
    const position = unitPositions.get(unit) || 0;
    unitPositions.set(unit, position + 1);
    const sourceTopic = unitTopics[position % unitTopics.length];
    const longQuestionIndex = slots.slice(0,index).filter(item => item.marks === 10).length;
    return { ...slot, _slotIndex: index, ...(slot.marks === 10 ? { formatGuide: longQuestionIndex % 2 === 0 ? 'single integrated task without labelled subparts' : 'three or four labelled subparts on separate lines' } : {}), sourceTopic: { ...sourceTopic, evidence: retrieveEvidence(sourceTopic) } };
  });
  // Smaller Groq requests return sooner and isolate quality retries to only the
  // affected slots; two requests in flight reduce total wait for large papers.
  // Keep Groq requests small enough to satisfy strict JSON schemas for papers
  // with many long-answer slots. Large 10–15 item schemas were often truncated
  // to just a few questions by the model even when the output-token budget was
  // raised. Batches also let validation retry only the questions that need it.
  const batchSize = provider === 'gemini' ? Math.min(10, slots.length) : ['groq', 'cerebras'].includes(provider) ? Math.min(5, slots.length) : slots.length;
  const generated = [];
  const batches = Array.from({ length: Math.ceil(plannedSlots.length / batchSize) }, (_, index) =>
    plannedSlots.slice(index * batchSize, (index + 1) * batchSize));
  // Run a small number of independent Gemini batches together. Keep Groq
  // batches sequential so they do not burst the account's request quota.
  const concurrency = provider === 'gemini' ? 3 : 1;
  for (let offset = 0; offset < batches.length; offset += concurrency) {
    const batchResults = await Promise.all(batches.slice(offset, offset + concurrency).map(async initialBatch => {
    let pendingBatch = initialBatch;
    const accepted = new Map();
    let attempts = 0;
    let failures = [];
    while (pendingBatch.length) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), provider === 'gemini' ? 120000 : 90000);
      try {
        const response = await callProvider(makePrompt({ body, slots: pendingBatch, topics, bankQuestions, failures }), topics, pendingBatch, body, pendingBatch.length, controller.signal, provider);
        const returned = Array.isArray(response.questions) ? response.questions : [];
        const usableCount = Math.min(returned.length, pendingBatch.length);
        const returnedSlots = pendingBatch.slice(0, usableCount);
        const preparedQuestions = returned.slice(0, usableCount).map((q, index) => {
          const slot = returnedSlots[index];
          const assignedSource = slot?.sourceTopic;
          const core = String(q.questionCore || '').trim();
          // Bloom levels are optional in the UI. When they are automatic, use
          // the level returned by the model to select a compatible opening
          // verb; otherwise a valid K3/K4 response could be prefixed with a
          // verb from another level and rejected for the whole batch.
          const bloomLevel = slot?.bloomLevel || q.bloomLevel || classifyBloom(core);
          const allowedVerbs = questionOpeningVerbs[bloomLevel] || [];
          const modelVerb = String(q.openingVerb || '').trim();
          const beginsWith = candidate => candidate && core.slice(0, candidate.length).toLowerCase() === candidate.toLowerCase()
            && (core.length === candidate.length || /\s/.test(core[candidate.length]));
          const coreVerb = allowedVerbs.find(beginsWith);
          const verb = allowedVerbs.includes(modelVerb) ? modelVerb : coreVerb || allowedVerbs[0] || modelVerb;
          const leadingVerb = [modelVerb, ...allowedVerbs].find(beginsWith);
          const remainder = leadingVerb ? core.slice(leadingVerb.length).trim() : core;
          const continuation = remainder && !/^I\b/.test(remainder) ? `${remainder[0].toLowerCase()}${remainder.slice(1)}` : remainder;
          const stem = `${verb} ${continuation}`.trim();
          const supportingMaterial = String(q.supportingMaterial || '').trim().slice(0, 1400);
          const text = (supportingMaterial ? `${stem}\n${supportingMaterial}` : stem)
            .replace(/\s*\(\s*\d+(?:\.\d+)?\s*marks?\s*\)/gi, '')
            .replace(/\b(?:Each subpart is worth|Each part carries)\s+\d+(?:\.\d+)?\s+marks?\.?/gi, '').trim();
          // A model may choose a different specific topic in the same unit.
          // Ground the actual stem in that unit instead of attaching an
          // unrelated heading to an otherwise valid question.
          const matchingSources = topics.filter(item => item.unit === assignedSource?.unit)
            .map(item => ({item, match:subtopicsFor(item.topic).find(part => questionUsesSubtopic(text, part))}))
            .filter(entry => entry.match);
          const matchedSource = matchingSources.find(entry => normalize(entry.item.topic) === normalize(assignedSource?.topic)) || matchingSources[0];
          const source = matchedSource?.item || assignedSource;
          const options = Array.isArray(q.options) ? q.options.map(option => String(option).trim()) : [];
          const answerText = String(q.answer || '').trim();
          const answerLetter = answerText.match(/^([A-D])(?:[).:]|\s|$)/i)?.[1]?.toUpperCase();
          const matchedAnswer = options.find(option => option.toLocaleLowerCase() === answerText.toLocaleLowerCase());
          const answer = matchedAnswer || (answerLetter ? options['ABCD'.indexOf(answerLetter)] || answerText : answerText);
          return {
            ...q,
            openingVerb: verb,
            text,
            unit: source?.unit,
            topic: source?.topic,
            syllabusReference: source?.topic,
            marks: slot?.marks,
            difficulty: difficultyForBloom(slot?.difficulty, bloomLevel),
            bloomLevel,
            bloomSource: provider,
            questionType: slot?.marks === 1 ? body.oneMarkType : 'SHORT',
            options: slot?.marks === 1 ? options : [],
            answer: slot?.marks === 1 ? answer : '',
            ...(source ? { subtopic: matchedSource?.match || normalizeSubtopic(source.topic, q.subtopic, text) } : {}),
          };
        });
        const checkedSlots = returnedSlots.map((slot, index) => ({ ...slot, difficulty: preparedQuestions[index]?.difficulty || slot.difficulty }));
        failures = usableCount
          ? checkQuestions(preparedQuestions, checkedSlots, topics, body, selectedUnits)
          : ['The model returned no questions. Retry the remaining slots.'];
        const perQuestionFailures = preparedQuestions.map((question, index) =>
          checkQuestions([question], [checkedSlots[index]], topics, body, selectedUnits));
        if (!failures.length && usableCount) {
          preparedQuestions.forEach((q, index) => {
            const topic = topics.find(item => item.unit === q.unit && normalize(item.topic) === normalize(q.syllabusReference));
            const storedQuestion = { ...q };
            delete storedQuestion.openingVerb;
            delete storedQuestion.questionCore;
            delete storedQuestion.supportingMaterial;
            delete storedQuestion.solution;
            if (storedQuestion.questionType === 'SHORT') storedQuestion.answer = '';
            accepted.set(returnedSlots[index]._slotIndex, { ...storedQuestion, _slotIndex: returnedSlots[index]._slotIndex, topic: topic.topic, subtopic: q.subtopic.slice(0, 200), bloomSource: 'requested-llm' });
          });
          pendingBatch = pendingBatch.slice(usableCount);
          attempts = 0;
          failures = [];
        } else {
          // Keep questions that already pass and repair only failed slots.
          // A weak answer should not make the model regenerate the whole batch.
          let retryIndexes = perQuestionFailures.flatMap((items, index) => items.length ? [index] : []);
          const duplicatePattern = /^Questions (\d+) and (\d+) are near-duplicates\./;
          const duplicateFailures = failures.filter(failure => duplicatePattern.test(failure));
          for (const failure of duplicateFailures) {
            const match = failure.match(duplicatePattern);
            retryIndexes.push(Number(match[1]) - 1, Number(match[2]) - 1);
          }
          if (usableCount < pendingBatch.length) retryIndexes.push(...Array.from({ length: pendingBatch.length - usableCount }, (_, index) => usableCount + index));
          retryIndexes = [...new Set(retryIndexes)].filter(index => index >= 0 && index < pendingBatch.length);
          const normalizeFailure = failure => failure.replace(/\bQuestion \d+\b/g, 'Question #');
          const individualFailureMessages = new Set(perQuestionFailures.flat().map(normalizeFailure));
          const unmatchedFailure = failures.some(failure =>
            !individualFailureMessages.has(normalizeFailure(failure))
            && !duplicatePattern.test(failure)
            && !failure.startsWith('Return exactly the requested number of questions.')
            && !failure.startsWith('Some requested marks/Bloom slots are missing.'));
          if (!retryIndexes.length || unmatchedFailure) retryIndexes = pendingBatch.map((_, index) => index);
          preparedQuestions.forEach((q, index) => {
            if (index >= usableCount || retryIndexes.includes(index)) return;
            const topic = topics.find(item => item.unit === q.unit && normalize(item.topic) === normalize(q.syllabusReference));
            const storedQuestion = { ...q };
            delete storedQuestion.openingVerb;
            delete storedQuestion.questionCore;
            delete storedQuestion.supportingMaterial;
            delete storedQuestion.solution;
            if (storedQuestion.questionType === 'SHORT') storedQuestion.answer = '';
            accepted.set(returnedSlots[index]._slotIndex, { ...storedQuestion, _slotIndex: returnedSlots[index]._slotIndex, topic: topic.topic, subtopic: q.subtopic.slice(0, 200), bloomSource: 'requested-llm' });
          });
          attempts++;
          if (attempts >= 2) throw new HttpError(502, `${providerName(provider)} returned questions that failed quality checks: ${failures.slice(0, 4).join(' ')}`);
          failures = retryIndexes.flatMap(index => perQuestionFailures[index] || []);
          if (!failures.length) failures = duplicateFailures.length ? duplicateFailures : ['Return exactly the requested number of questions.'];
          pendingBatch = retryIndexes.map(index => pendingBatch[index]);
        }
      } catch (error) {
        if (error instanceof HttpError) throw error;
        if (error.name === 'AbortError' || error.name === 'TimeoutError') throw new HttpError(504, `${providerName(provider)} question generation timed out. Reduce the question count and try again.`);
        throw new HttpError(502, `Could not connect to ${providerName(provider)}. Check the service and try again.`);
      } finally { clearTimeout(timeout); }
    }
    return [...accepted.entries()].sort(([left], [right]) => left - right).map(([, question]) => question);
    }));
    generated.push(...batchResults.flat());
  }
  const wholePaperFailures = [
    ...checkQuestions(generated, generated.map(question => ({ ...plannedSlots[question._slotIndex], difficulty: question.difficulty })), topics, body, selectedUnits),
    ...checkUnitCoverage(generated, selectedUnits),
  ];
  if (wholePaperFailures.length) throw new HttpError(502, `${providerName(provider)} returned questions that failed quality checks: ${wholePaperFailures.slice(0, 4).join(' ')}`);
  return generated.map((question, index) => {
    const studentQuestion = { ...question };
    delete studentQuestion.answerCheck;
    delete studentQuestion._slotIndex;
    return { ...studentQuestion, id: `${provider.toUpperCase()}${index + 1}` };
  });
}
