'use strict';

const score = { pass: 0, fail: 0 };

const check = (n, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { score.pass++; console.log(`  ok    ${n}`); }
  else { score.fail++; console.log(`  FAIL  ${n}\n          got  ${JSON.stringify(got)}\n          want ${JSON.stringify(want)}`); }
};

const ok = (n, cond, detail) => {
  if (cond || !detail) return check(n, !!cond, true);
  score.fail++;
  console.log(`  FAIL  ${n}\n          ${detail}`);
};

const report = () => {
  console.log(`\n${score.pass} passed, ${score.fail} failed`);
  return score.fail;
};

module.exports = { check, ok, score, report };
