// Own goals belong to the conceding side. Require agreement with the
// displayed total before crediting them. Never add shootout kicks.
export function teamGoals(side, opponent) {
  const s = side?.shoot, other = opponent?.shoot;
  const count = x => /^(0|[1-9]\d?)$/.test(String(x)) ? Number(x) : null;
  const base = count(s?.goalTotal);
  const own = count(other?.ownGoal ?? 0);
  if (base === null || own === null) return null;
  if (!own || count(s.shootOutScore ?? 0) !== 0 || count(other?.shootOutScore ?? 0) !== 0) return base;
  const display = count(s.goalTotalDisplay);
  if (display === base) return base;
  return display === base + own ? display : null;
}
