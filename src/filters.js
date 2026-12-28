function esc(s){ return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
// Shared helpers for list-page filters, pagination and CSV export.
export const PAGE_SIZE = 50;

export function pageNum(url, pageSize = PAGE_SIZE) {
  const n = Number(url.searchParams.get("page") || 1);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

export function paginate(rows, page, pageSize = PAGE_SIZE) {
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const p = Math.min(Math.max(1, page), totalPages);
  const start = (p - 1) * pageSize;
  return { rows: rows.slice(start, start + pageSize), page: p, totalPages, total, pageSize };
}

export function csvResponse(filename, header, rows) {
  const cell = (v) => {
    let s = String(v ?? "");
    // A typed name that starts like a formula (=, +, @, or - before a letter) is kept as text in Excel.
    if (typeof v === "string" && /^([=+@\t\r]|-[^\d.])/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const out = [header.map(cell).join(",")];
  for (const r of rows) out.push(r.map(cell).join(","));
  return new Response(out.join("\r\n") + "\r\n", {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
    },
  });
}


export function pageLinks(basePath, params, page, totalPages) {
  const mk = (p) => {
    const u = new URLSearchParams(params);
    if (p > 1) u.set("page", String(p)); else u.delete("page");
    return `${basePath}?${u.toString()}`;
  };
  const links = [];
  if (page > 1) links.push(`<a class="btn ghost sm" href="${mk(page - 1)}">Prev</a>`);
  for (let i = 1; i <= totalPages; i++) {
    if (i === 1 || i === totalPages || Math.abs(i - page) <= 2) {
      links.push(`<a class="btn ${i === page ? "gold" : "ghost"} sm" href="${mk(i)}">${i}</a>`);
    } else if (links[links.length - 1] !== "…") {
      links.push("…");
    }
  }
  if (page < totalPages) links.push(`<a class="btn ghost sm" href="${mk(page + 1)}">Next</a>`);
  return links.join(" ");
}

export function keepParams(url, extra = {}) {
  const u = new URLSearchParams(url.searchParams);
  for (const [k, v] of Object.entries(extra)) {
    if (v == null || v === "") u.delete(k); else u.set(k, String(v));
  }
  return u;
}

export function savedFilterBar(page, saved, currentParams) {
  const opts = saved.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("");
  const href = (s) => esc(`${page}${s.params ? `?${s.params}` : ""}`);
  return `<div class="no-print" style="display:flex;gap:8px;align-items:center;margin:8px 0;flex-wrap:wrap">
    ${saved.map((s) => `<a class="btn ghost sm" href="${href(s)}">${esc(s.name)}</a>`).join(" ")}
    <form method="post" action="/saved-filters/save" style="display:flex;gap:6px;align-items:center">
      <input type="hidden" name="page" value="${esc(page)}">
      <input type="hidden" name="params" value="${esc(currentParams)}">
      <input name="name" placeholder="Save these choices as…" style="max-width:200px" maxlength="60">
      <button class="btn ghost sm" type="submit">Save filter</button>
    </form>
    ${saved.length ? `<form method="post" action="/saved-filters/delete" style="display:flex;gap:6px;align-items:center">
      <input type="hidden" name="page" value="${esc(page)}">
      <select name="id">${opts}</select>
      <button class="btn ghost sm" type="submit">Delete saved</button>
    </form>` : ""}
  </div>`;
}

