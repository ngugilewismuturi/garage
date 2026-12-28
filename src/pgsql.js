// The program's SQL is written for SQLite. Postgres reads the same text with two differences:
//  - ? placeholders: Postgres numbers them $1, $2, ...
//  - mixed-case names such as staffPay: Postgres lowers them to staffpay unless they are in double
//    quotes, so the pages would look for row.staffPay and find nothing.
// pgText rewrites both. Text in single quotes, names already in double quotes and -- comments stay as they are.
// The program's own tables and columns are all lower case, so a name with a capital is always a label (AS ...).
export function pgText(sql, param = (n) => `$${n}`) {
  const s = String(sql);
  let out = "", n = 0, i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === c) { if (s[j + 1] === c) { j += 2; continue; } break; }
        j++;
      }
      out += s.slice(i, j + 1);
      i = j + 1;
    } else if (c === "-" && s[i + 1] === "-") {
      const e = s.indexOf("\n", i);
      const end = e < 0 ? s.length : e;
      out += s.slice(i, end);
      i = end;
    } else if (c === "?") {
      n += 1;
      out += param(n);
      i += 1;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < s.length && /[A-Za-z0-9_$]/.test(s[j])) j++;
      const word = s.slice(i, j);
      out += /^[a-z_][a-z0-9_]*[A-Z]/.test(word) ? `"${word}"` : word;
      i = j;
    } else if (/[0-9]/.test(c)) {
      // A number (or the digits of $1) is copied whole, so 1e5 is not read as a name.
      let j = i + 1;
      while (j < s.length && /[A-Za-z0-9_.]/.test(s[j])) j++;
      out += s.slice(i, j);
      i = j;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}
