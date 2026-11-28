const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync("frontend/js/questions.js", "utf8");
const context = { window: {} };
vm.runInNewContext(source, context, { filename: "frontend/js/questions.js" });
const subjects = context.window.SEED_SUBJECTS;
const errors = [];
const subjectIds = new Set();
const questionIds = new Set();
const allowedTypes = new Set(["mcq", "multi", "tf", "drag"]);

if (!Array.isArray(subjects) || !subjects.length) errors.push("SEED_SUBJECTS phải là mảng có dữ liệu.");
for (const subject of subjects || []) {
  if (!subject.id || !subject.name) errors.push("Môn học thiếu id/name.");
  if (subjectIds.has(subject.id)) errors.push(`ID môn bị trùng: ${subject.id}`);
  subjectIds.add(subject.id);
  if (!Array.isArray(subject.questions)) errors.push(`Môn ${subject.id} thiếu questions[]`);
  for (const q of subject.questions || []) {
    const label = q.id || "(không có ID)";
    if (!q.id) errors.push(`Câu hỏi thiếu ID: ${label}`);
    if (questionIds.has(q.id)) errors.push(`ID câu hỏi trùng: ${q.id}`);
    questionIds.add(q.id);
    if (!q.question || !q.topic) errors.push(`${label}: thiếu question/topic`);
    if (!allowedTypes.has(q.type)) { errors.push(`${label}: type không hỗ trợ (${q.type})`); continue; }
    if (q.type === "mcq" || q.type === "multi") {
      if (!Array.isArray(q.options) || q.options.length < 2) errors.push(`${label}: options cần ít nhất 2 lựa chọn`);
      const answers = Array.isArray(q.answer) ? q.answer : [q.answer];
      if (!answers.length || answers.some(a => !Number.isInteger(a) || a < 0 || a >= (q.options || []).length))
        errors.push(`${label}: answer nằm ngoài options`);
      if (q.type === "mcq" && answers.length !== 1) errors.push(`${label}: mcq phải có đúng 1 đáp án`);
      if (q.type === "multi" && answers.length < 2) errors.push(`${label}: multi cần ít nhất 2 đáp án`);
    }
    if (q.type === "tf") {
      if (!Array.isArray(q.statements) || !q.statements.length) errors.push(`${label}: tf thiếu statements[]`);
      for (const st of q.statements || []) if (!st.text || typeof st.answer !== "boolean") errors.push(`${label}: statement phải có text và answer boolean`);
    }
    if (q.type === "drag") {
      if (!Array.isArray(q.pairs) || q.pairs.length < 2) errors.push(`${label}: drag cần ít nhất 2 pairs`);
      for (const pair of q.pairs || []) if (!pair.term || !pair.definition) errors.push(`${label}: pair thiếu term/definition`);
    }
  }
}
if (errors.length) {
  console.error(errors.join("\\n"));
  process.exit(1);
}
console.log(`PASS: ${subjects.length} môn, ${questionIds.size} câu hỏi; schema và ID hợp lệ.`);
