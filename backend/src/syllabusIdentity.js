// Prefer a course code and title printed together on the syllabus.
export function syllabusIdentity(text, fileName = '') {
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const pattern = /\b([0-9]{2}[A-Z]{2,6}[0-9]{2,4}[A-Z]?)\s*(?:[-–—:|]\s*|\s+)([A-Za-z][A-Za-z &()/.,-]{2,75})$/;
  for (const line of lines) {
    const match = line.match(pattern);
    if (match && !/\b(?:syllabus|prerequisites|preamble)\b/i.test(match[2])) {
      const name = match[2].trim().replace(/\s+/g, ' ').replace(/[.,-]+$/, '');
      return { subjectCode: match[1].toUpperCase(), subjectName: name.toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) };
    }
  }
  const base = String(fileName).replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const match = base.match(/^([0-9]{2}[A-Z]{2,6}[0-9]{2,4}[A-Z]?)\s+(.+?)(?:\s+syllabus)?$/i);
  if (match) return { subjectCode: match[1].toUpperCase(), subjectName: match[2].trim().toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) };
  return {};
}
