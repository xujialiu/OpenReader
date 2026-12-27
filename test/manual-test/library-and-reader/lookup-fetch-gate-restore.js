(() => {
  const g = globalThis.__hopeGate;
  if (!g) return 'gate absent';
  const restored = g.restore();
  if (!restored) throw Error('A later fetch observer prevented restoration');
  return 'restored';
})()
