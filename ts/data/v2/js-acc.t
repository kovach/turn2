-- Equivalent to @last. Keep exact term handles, not decoded JS values.
#js-acc latest {
  return {
    identity: [],
    idempotent: true,
    inject(value, moment, exact) { return [{ moment, exact }]; },
    combine(a, b) {
      const all = a.concat(b);
      return all.filter((x, i) =>
        !all.some(y => before(x.moment, y.moment)) &&
        !all.slice(0, i).some(y => x.moment === y.moment && x.exact === y.exact));
    },
    readout(xs) { return xs.map(x => x.exact); }
  };
}

#acc current : item (js@latest location)
move Item L / current Item L

~game
  ~first; ~later; ~check
first, +move a old
later, +move a forest
later, +move a village
later, +move b 007
check, current Item L, ^answer Item L
