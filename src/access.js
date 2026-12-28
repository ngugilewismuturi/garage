// One rules table for the menu and the server guard (GET and POST).
// Access is picked from the fixed list; job title is kept separately in users.job_title.
export const ACCESS = [
  ["director", "Director"], ["manager", "Manager"], ["cashier", "Sales person"],
  ["mechanic", "Engineer"], ["storekeeper", "Store keeper"], ["none", "No login"],
];
export const roleLabel = (r) => ({ director: "Director", manager: "Manager", cashier: "Sales person", storekeeper: "Store keeper", mechanic: "Engineer", maintainer: "Support", none: "No login" }[r] || r);

// The two bosses: the director sees and does everything; the manager does everything except
// Settings and reopening a closed month.
export const isBoss = (u) => u?.role === "director" || u?.role === "manager";

const ALL = ["director", "manager", "cashier", "storekeeper", "mechanic", "maintainer"];
const FRONT = ["director", "manager", "cashier"];
const WORK = ["director", "manager", "mechanic"];
const MANAGER = ["director", "manager"];

// What each part of the system is called in the rules. The menu and the guard both read this.
export const ROLES = {
  dashboard: ALL,
  password: ALL,
  search: ALL,
  front: FRONT,
  debts: FRONT,
  customers: FRONT,
  registrations: FRONT,
  quotations: FRONT,
  invoices: FRONT,
  payments: FRONT,
  releaseNotes: FRONT,
  jobCards: MANAGER,
  workReports: WORK,
  photos: ["director", "manager", "cashier", "mechanic"],
  attendance: WORK,
  parts: ALL,
  partsEdit: ["director", "manager", "cashier", "storekeeper"],
  stock: ["director", "manager", "cashier", "storekeeper"],
  expenses: ["director", "manager", "storekeeper"],
  pettyCash: ["director", "manager", "cashier", "storekeeper"],
  payroll: MANAGER,
  reports: MANAGER,
  approvals: MANAGER,
  employees: MANAGER,
  audit: MANAGER,
  reopenMonth: ["director"],
  settings: ["director", "maintainer"],
};
export const can = (role, key) => (ROLES[key] || []).includes(role);

// Every address the server answers, and who may open it. A list's .csv export has the same rule as
// the list. An address with no rule here is refused, so a new page stays closed until it is added.
const PAGE = (names) => new RegExp(`^\\/(${names})(\\.csv)?(\\/|$)`);
const PATH_RULES = [
  [/^\/$/, "dashboard"],
  [/^\/password$/, "password"],
  [/^\/search$/, "search"],
  [/^\/saved-filters\/(save|delete)$/, "dashboard"],
  [PAGE("customers|registrations|checklists|quotations|invoices|release-notes|orders"), "front"],
  [PAGE("payments|credit-debit-notes"), "payments"],
  [PAGE("debts"), "debts"],
  [/^\/docs\/(receipt|credit|debit)\/\d+\/void$/, "front"],
  [/^\/doc\/(quotation|invoice|receipt|credit|debit|release|statement|collective|checklist)(\/|$)/, "front"],
  [/^\/doc\/jobcard(\/|$)/, "jobCards"],
  [/^\/doc\/workreport(\/|$)/, "workReports"],
  [PAGE("job-cards"), "jobCards"],
  [PAGE("work-reports"), "workReports"],
  [PAGE("attendance"), "attendance"],
  [/^\/api\/photo$/, "photos"],
  [/^\/parts\/(new|\d+\/(edit|stock))$/, "partsEdit"],
  [PAGE("parts"), "parts"],
  [PAGE("stock-movements"), "stock"],
  [PAGE("expenses"), "expenses"],
  [/^\/petty-cash(\/|$)/, "pettyCash"],
  [/^\/reports\/reopen-month$/, "reopenMonth"],
  [PAGE("payroll|reports|employees|audit|approvals"), "payroll"],
  [/^\/settings(\/|$)/, "settings"],
];

// True when the login may open this address. No rule means no.
export function allowed(role, path) {
  const rule = PATH_RULES.find(([re]) => re.test(path));
  if (!rule) return false;
  return can(role, rule[1]);
}
