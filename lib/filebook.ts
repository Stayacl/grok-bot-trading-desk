import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { QueryResult, QueryResultRow } from "pg";

type Row = QueryResultRow;

type Book = {
  settings: Row;
  bot_state: Row;
  cycle_lock: Row;
  candidates: Row[];
  positions: Row[];
  trades: Row[];
  logs: Row[];
  pending_orders: Row[];
  equity_points: Row[];
  price_ticks: Row[];
  seq: Record<string, number>;
};

const SINGLETONS = new Set(["settings", "bot_state", "cycle_lock"]);
const SEQUENCES = ["positions", "trades", "logs", "pending_orders", "equity_points", "price_ticks"];

let book: Book | null = null;
let queue: Promise<void> = Promise.resolve();

export function resetFileBookForTests(): void {
  book = null;
  queue = Promise.resolve();
}

function nowIso(): string {
  return new Date().toISOString();
}

function freshBook(): Book {
  const now = nowIso();
  return {
    settings: {
      id: 1,
      scan_interval_sec: 300,
      min_liquidity_usd: 30000,
      min_age_hours: 1,
      max_age_days: 7,
      risk_pct: 0.02,
      max_position_pct: 0.25,
      stop_loss_pct: 0.08,
      take_profit_ladder: [0.12, 0.25, 0.45],
      take_profit_fractions: [0.34, 0.33, 0.33],
      trailing_activate_pct: 0.08,
      trailing_distance_pct: 0.06,
      time_stop_sec: 900,
      slippage_bps: 100,
      live_enabled: false,
      auto_approve: false,
      capital_cap_usd: 10_000,
      starting_equity_usd: 10_000,
      max_open_positions: 4,
      killed: false,
      updated_at: now,
      default_swap_fee_pct: 0.005,
      base_fee_lamports: 5000,
      priority_fee_lamports: 50000,
      platform_fee_pct: 0,
      max_round_trip_pct: 0.03,
      buy_score_min: 70,
      pace_version: 0,
      strategy_version: 0,
      reset_book: false,
    },
    bot_state: {
      id: 1,
      cash_usd: 30,
      book_version: 0,
      last_scan_at: null,
      last_price_at: null,
      scanning: false,
      pairs_scanned: 0,
      eligible: 0,
      validated: 0,
      blocked: 0,
      sentiment: 0,
      fresh_memes: 0,
      last_error: null,
      wallet_address: null,
      sol_balance: null,
      usdc_balance: null,
      wallet_checked_at: null,
      regime: null,
      reset_at: null,
      strategy_since: null,
      pair_cache: null,
    },
    cycle_lock: { id: 1, owner: null, until: null },
    candidates: [],
    positions: [],
    trades: [],
    logs: [],
    pending_orders: [],
    equity_points: [],
    price_ticks: [],
    seq: {},
  };
}

function dataDir(): string {
  return process.env.DESK_DATA_DIR || join(process.cwd(), ".data");
}

function bookPath(): string {
  return join(dataDir(), "desk.json");
}

function hydrate(raw: Partial<Book> | null): Book {
  const base = freshBook();
  if (!raw) return base;
  const next: Book = {
    ...base,
    ...raw,
    settings: { ...base.settings, ...(raw.settings ?? {}) },
    bot_state: { ...base.bot_state, ...(raw.bot_state ?? {}) },
    cycle_lock: { ...base.cycle_lock, ...(raw.cycle_lock ?? {}) },
    candidates: raw.candidates ?? [],
    positions: raw.positions ?? [],
    trades: raw.trades ?? [],
    logs: raw.logs ?? [],
    pending_orders: raw.pending_orders ?? [],
    equity_points: raw.equity_points ?? [],
    price_ticks: raw.price_ticks ?? [],
    seq: { ...base.seq, ...(raw.seq ?? {}) },
  };
  for (const name of SEQUENCES) {
    const rows = rowsOf(next, name);
    const max = rows.reduce((hi, row) => Math.max(hi, Number(row.id) || 0), 0);
    next.seq[name] = Math.max(Number(next.seq[name]) || 0, max);
  }
  return next;
}

function load(): Book {
  if (book) return book;
  const path = bookPath();
  try {
    book = hydrate(JSON.parse(readFileSync(path, "utf8")) as Partial<Book>);
  } catch {
    book = freshBook();
    persist(book);
  }
  return book;
}

function persist(current: Book): void {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  const path = bookPath();
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(current));
  renameSync(tmp, path);
}

function rowsOf(current: Book, table: string): Row[] {
  if (table === "settings") return [current.settings];
  if (table === "bot_state") return [current.bot_state];
  if (table === "cycle_lock") return [current.cycle_lock];
  const value = (current as unknown as Record<string, Row[]>)[table];
  if (!Array.isArray(value)) throw new Error(`table inconnue: ${table}`);
  return value;
}

function setRows(current: Book, table: string, rows: Row[]): void {
  if (SINGLETONS.has(table)) throw new Error(`table singleton: ${table}`);
  (current as unknown as Record<string, Row[]>)[table] = rows;
}

function result(rows: Row[], rowCount = rows.length): QueryResult {
  return { rows, rowCount, command: "", oid: 0, fields: [] } as unknown as QueryResult;
}

function copyRow(row: Row): Row {
  return { ...row };
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (typeof a === "boolean" || typeof b === "boolean") return false;
  const numeric = /^-?\d+(\.\d+)?$/;
  const aNum = typeof a === "number" || (typeof a === "string" && numeric.test(a));
  const bNum = typeof b === "number" || (typeof b === "string" && numeric.test(b));
  if (aNum && bNum) return Number(a) === Number(b);
  return String(a) === String(b);
}

function splitTop(input: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  const needle = separator.toUpperCase();
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (depth === 0 && input.slice(i, i + separator.length).toUpperCase() === needle) {
      parts.push(cur.trim());
      cur = "";
      i += separator.length - 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function splitComma(input: string): string[] {
  return splitTop(input, ",");
}

function param(params: unknown[], token: string): unknown {
  const match = token.match(/^\$(\d+)$/);
  if (!match) throw new Error(`paramètre ${token}`);
  return params[Number(match[1]) - 1];
}

function evalExpr(expr: string, row: Row, params: unknown[]): unknown {
  const text = expr.trim();
  const plusInterval = text.match(/^now\(\)\s*\+\s*interval\s+'(\d+)\s+minutes'$/i);
  if (plusInterval) return new Date(Date.now() + Number(plusInterval[1]) * 60_000).toISOString();
  const minusInterval = text.match(/^now\(\)\s*-\s*interval\s+'(\d+)\s+(minutes|minute|seconds|second|hours|hour)'$/i);
  if (minusInterval) {
    const n = Number(minusInterval[1]);
    const unit = minusInterval[2].toLowerCase();
    const ms = unit.startsWith("hour") ? n * 3_600_000 : unit.startsWith("min") ? n * 60_000 : n * 1_000;
    return new Date(Date.now() - ms).toISOString();
  }
  const jsonb = text.match(/^(\$\d+)::jsonb$/i);
  if (jsonb) {
    const value = param(params, jsonb[1]);
    if (typeof value === "string") {
      try {
        return JSON.parse(value) as unknown;
      } catch {
        return value;
      }
    }
    return value;
  }
  if (/^now\(\)$/i.test(text)) return nowIso();
  if (/^null$/i.test(text)) return null;
  if (/^true$/i.test(text)) return true;
  if (/^false$/i.test(text)) return false;
  if (/^\$\d+$/.test(text)) return param(params, text);
  const quoted = text.match(/^'((?:''|[^'])*)'$/);
  if (quoted) return quoted[1].replace(/''/g, "'");
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  const math = text.match(/^([a-z_][a-z0-9_]*)\s*([+-])\s*\$(\d+)$/i);
  if (math) {
    const base = Number(row[math[1]] ?? 0);
    const delta = Number(params[Number(math[3]) - 1] ?? 0);
    return math[2] === "+" ? base + delta : base - delta;
  }
  const coalesce = text.match(/^COALESCE\(\s*\$(\d+)\s*,\s*([a-z_][a-z0-9_]*)\s*\)$/i);
  if (coalesce) {
    const value = params[Number(coalesce[1]) - 1];
    return value == null ? row[coalesce[2]] : value;
  }
  const caseNow = text.match(/^CASE WHEN \$(\d+) = '([^']*)' THEN now\(\) ELSE ([a-z_][a-z0-9_]*) END$/i);
  if (caseNow) {
    return String(params[Number(caseNow[1]) - 1]) === caseNow[2] ? nowIso() : row[caseNow[3]];
  }
  const caseParam = text.match(/^CASE WHEN \$(\d+) = '([^']*)' THEN \$(\d+) ELSE ([a-z_][a-z0-9_]*) END$/i);
  if (caseParam) {
    return String(params[Number(caseParam[1]) - 1]) === caseParam[2]
      ? params[Number(caseParam[3]) - 1]
      : row[caseParam[4]];
  }
  if (/^[a-z_][a-z0-9_]*$/i.test(text)) return row[text];
  throw new Error(`expression non gérée: ${text}`);
}

function predicate(part: string, row: Row, params: unknown[]): boolean {
  const text = part.trim();
  if (text.startsWith("(") && text.endsWith(")")) {
    return splitTop(text.slice(1, -1), " OR ").some((item) => predicate(item, row, params));
  }
  const isNull = text.match(/^([a-z_][a-z0-9_]*)\s+IS\s+NULL$/i);
  if (isNull) return row[isNull[1]] == null;
  const notNull = text.match(/^([a-z_][a-z0-9_]*)\s+IS\s+NOT\s+NULL$/i);
  if (notNull) return row[notNull[1]] != null;
  const cmp = text.match(/^([a-z_][a-z0-9_]*)\s*(<>|!=|>=|<=|=|>|<)\s*([\s\S]+)$/);
  if (!cmp) throw new Error(`filtre non géré: ${text}`);
  const left = row[cmp[1]];
  const right = evalExpr(cmp[3], row, params);
  const op = cmp[2];
  if (left == null || right == null) {
    if (op === "=") return left == null && right == null;
    if (op === "<>" || op === "!=") return !(left == null && right == null);
    return false;
  }
  if (op === "=") return same(left, right);
  if (op === "<>" || op === "!=") return !same(left, right);
  const ln = typeof left === "number" ? left : Number(left);
  const rn = typeof right === "number" ? right : Number(right);
  const useNum = Number.isFinite(ln) && Number.isFinite(rn) && !Number.isNaN(Number(left)) && !Number.isNaN(Number(right));
  const a = useNum ? ln : String(left);
  const b = useNum ? rn : String(right);
  if (op === ">") return a > b;
  if (op === "<") return a < b;
  if (op === ">=") return a >= b;
  return a <= b;
}

function whereMatch(where: string | null, row: Row, params: unknown[]): boolean {
  if (!where) return true;
  return splitTop(where, " AND ").every((part) => predicate(part, row, params));
}

function compare(a: unknown, b: unknown, desc: boolean, nullsLast: boolean): number {
  const aNull = a == null;
  const bNull = b == null;
  if (aNull || bNull) {
    if (aNull && bNull) return 0;
    if (nullsLast) return aNull ? 1 : -1;
    return aNull ? 1 : -1;
  }
  const numeric = /^-?\d+(\.\d+)?$/;
  const aNum = typeof a === "number" || (typeof a === "string" && numeric.test(a));
  const bNum = typeof b === "number" || (typeof b === "string" && numeric.test(b));
  let order = 0;
  if (aNum && bNum) order = Number(a) - Number(b);
  else order = String(a).localeCompare(String(b));
  return desc ? -order : order;
}

function sortRows(rows: Row[], order: string): Row[] {
  const keys = splitComma(order);
  return [...rows].sort((a, b) => {
    for (const key of keys) {
      if (/CASE WHEN mode = 'live' THEN 0 ELSE 1 END/i.test(key)) {
        const av = a.mode === "live" ? 0 : 1;
        const bv = b.mode === "live" ? 0 : 1;
        if (av !== bv) return av - bv;
        continue;
      }
      const match = key.trim().match(/^([a-z_][a-z0-9_]*)\s+(ASC|DESC)(?:\s+NULLS\s+LAST)?$/i);
      if (!match) throw new Error(`tri non géré: ${key}`);
      const diff = compare(a[match[1]], b[match[1]], match[2].toUpperCase() === "DESC", /NULLS LAST/i.test(key));
      if (diff !== 0) return diff;
    }
    return 0;
  });
}

function project(row: Row, cols: string): Row {
  if (cols.trim() === "*") return copyRow(row);
  const out: Row = {};
  for (const col of splitComma(cols)) {
    const alias = col.match(/^(.*?)\s+AS\s+([a-z_][a-z0-9_]*)$/i);
    const name = (alias ? alias[2] : col).trim();
    const src = (alias ? alias[1] : col).trim();
    if (/^\d+$/.test(src)) out[name] = Number(src);
    else if (/^'(.*)'$/.test(src)) out[name] = src.slice(1, -1);
    else out[name] = row[src];
  }
  return out;
}

function peel(sql: string): { sql: string; limit: number | null; order: string | null; where: string | null; returning: string | null } {
  let text = sql.trim();
  let returning: string | null = null;
  const ret = text.match(/\sRETURNING\s+([a-z_][a-z0-9_]*)\s*$/i);
  if (ret?.index != null) {
    returning = ret[1];
    text = text.slice(0, ret.index).trim();
  }
  let limit: number | null = null;
  const lim = text.match(/\sLIMIT\s+(\d+)\s*$/i);
  if (lim?.index != null) {
    limit = Number(lim[1]);
    text = text.slice(0, lim.index).trim();
  }
  let order: string | null = null;
  const ord = text.match(/\sORDER BY\s+([\s\S]+)$/i);
  if (ord?.index != null) {
    order = ord[1].trim();
    text = text.slice(0, ord.index).trim();
  }
  let where: string | null = null;
  const clause = text.match(/\sWHERE\s+([\s\S]+)$/i);
  if (clause?.index != null) {
    where = clause[1].trim();
    text = text.slice(0, clause.index).trim();
  }
  return { sql: text, limit, order, where, returning };
}

function nextId(current: Book, table: string): number {
  const id = (current.seq[table] ?? 0) + 1;
  current.seq[table] = id;
  return id;
}

function stamp(table: string, row: Row): void {
  const now = nowIso();
  if (table === "positions" && row.opened_at == null) row.opened_at = now;
  if ((table === "trades" || table === "logs" || table === "equity_points" || table === "price_ticks") && row.at == null) row.at = now;
  if (table === "pending_orders" && row.created_at == null) row.created_at = now;
  if (table === "candidates" && row.updated_at == null) row.updated_at = now;
}

function defaults(table: string): Row {
  if (table === "positions") {
    return {
      tp_done: 0,
      realized_pnl: 0,
      closed_at: null,
      exit_price: null,
      close_reason: null,
      signature: null,
      manage_after: null,
      entry_mid: null,
      liquidity_usd: 0,
      swap_fee_pct: 0.005,
      platform_fee_pct: 0,
      network_fee_usd: 0,
      fees_usd: 0,
      decimals: null,
      pair_address: null,
    };
  }
  if (table === "trades") return { position_id: null, pnl_usd: null, reason: null, signature: null, fees_usd: null, mid_price: null };
  if (table === "logs") return { symbol: null, size_usd: null, pnl_usd: null };
  if (table === "pending_orders") return { position_id: null, pair_address: null, decimals: null, token_amount: null, decided_at: null, signature: null, error: null, reason: null };
  return {};
}

function insertRow(current: Book, table: string, cols: string[], values: string[], params: unknown[], returning: string | null): QueryResult {
  const row: Row = { ...defaults(table) };
  if (SEQUENCES.includes(table)) row.id = nextId(current, table);
  cols.forEach((col, index) => {
    row[col.trim()] = evalExpr(values[index], row, params);
  });
  stamp(table, row);
  if (table === "candidates") {
    const idx = current.candidates.findIndex((item) => same(item.mint, row.mint));
    if (idx >= 0) current.candidates[idx] = { ...current.candidates[idx], ...row };
    else current.candidates.push(row);
  } else {
    rowsOf(current, table).push(row);
  }
  const stored = table === "candidates" ? current.candidates[current.candidates.length - 1] : row;
  return result(returning ? [{ [returning]: stored[returning] }] : [], 1);
}

function upsertCandidate(current: Book, params: unknown[]): QueryResult {
  const mint = String(params[0]);
  const prev = current.candidates.find((item) => String(item.mint) === mint);
  const row: Row = {
    mint,
    symbol: params[1],
    name: params[2],
    pair_address: params[3],
    price_usd: params[4],
    liquidity_usd: params[5],
    age_hours: params[6],
    change_h1: params[7],
    change_h24: params[8],
    volume_h24: params[9],
    decimals: params[10] == null ? (prev?.decimals ?? null) : params[10],
    verdict: params[11],
    verdict_reason: params[12],
    rug_score: params[13],
    lp_locked_pct: params[14],
    top_holder_pct: params[15],
    swap_fee_pct: params[16],
    change_m5: params[17] ?? prev?.change_m5 ?? null,
    volume_h1: params[18] ?? prev?.volume_h1 ?? null,
    buys_h1: params[19] ?? prev?.buys_h1 ?? null,
    sells_h1: params[20] ?? prev?.sells_h1 ?? null,
    updated_at: nowIso(),
  };
  if (prev) Object.assign(prev, row);
  else current.candidates.push(row);
  if (current.candidates.length > 40) {
    current.candidates.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    current.candidates.length = 40;
  }
  return result([], 1);
}

function within(value: unknown, ms: number): boolean {
  if (value == null) return false;
  const time = new Date(String(value)).getTime();
  return Number.isFinite(time) && Date.now() - time < ms;
}

function pickCandidate(current: Book, sql: string): QueryResult {
  const minutes = [...sql.matchAll(/interval '(\d+) minutes'/gi)].map((match) => Number(match[1]));
  const freshMs = (minutes[0] ?? 20) * 60_000;
  const buyMs = (minutes[1] ?? 30) * 60_000;
  const open = new Set(current.positions.filter((row) => row.status === "open").map((row) => String(row.mint)));
  const recent = new Set(
    current.trades.filter((row) => row.side === "BUY" && within(row.at, buyMs)).map((row) => String(row.mint)),
  );
  const pending = new Set(current.pending_orders.filter((row) => row.status === "pending").map((row) => String(row.mint)));
  let rows = current.candidates.filter(
    (row) =>
      row.verdict === "VALIDÉ" &&
      Number(row.price_usd) > 0 &&
      within(row.updated_at, freshMs) &&
      !open.has(String(row.mint)) &&
      !recent.has(String(row.mint)) &&
      !pending.has(String(row.mint)),
  );
  rows = sortRows(rows, "change_h1 DESC NULLS LAST, liquidity_usd DESC NULLS LAST");
  const pick = rows[0];
  return result(pick ? [copyRow(pick)] : []);
}

function tradeStats(current: Book): QueryResult {
  let best: number | null = null;
  let buys = 0;
  let wins = 0;
  let losses = 0;
  for (const row of current.trades) {
    if (row.side === "BUY") buys += 1;
    if (row.pnl_usd != null) {
      const pnl = Number(row.pnl_usd);
      if (best == null || pnl > best) best = pnl;
    }
    if (row.side === "SELL" && row.pnl_usd != null && Number(row.pnl_usd) > 0) wins += 1;
    if (row.side === "SELL" && row.pnl_usd != null && Number(row.pnl_usd) <= 0) losses += 1;
  }
  return result([{ buys, wins, losses, best: best ?? 0 }]);
}

function execute(sql: string, params: unknown[] = []): QueryResult {
  const current = load();
  const norm = sql.replace(/\s+/g, " ").trim();
  const done = (value: QueryResult, wrote: boolean): QueryResult => {
    if (wrote) persist(current);
    return value;
  };

  if (/^TRUNCATE /i.test(norm)) {
    const restart = /RESTART IDENTITY/i.test(norm);
    const names = norm
      .replace(/^TRUNCATE\s+/i, "")
      .replace(/\s+RESTART IDENTITY\s*$/i, "")
      .split(",")
      .map((name) => name.trim());
    for (const name of names) {
      setRows(current, name, []);
      if (restart) current.seq[name] = 0;
    }
    return done(result([]), true);
  }

  const trim = norm.match(/^DELETE FROM ([a-z_][a-z0-9_]*) WHERE id NOT IN \(SELECT id FROM \1 ORDER BY id DESC LIMIT (\d+)\)$/i);
  if (trim) {
    const table = trim[1];
    const limit = Number(trim[2]);
    const ranked = [...rowsOf(current, table)].sort((a, b) => Number(b.id) - Number(a.id));
    const keep = new Set(ranked.slice(0, limit).map((row) => row.id));
    setRows(current, table, ranked.filter((row) => keep.has(row.id)));
    return done(result([]), true);
  }

  if (/COUNT\(\*\) FILTER/i.test(norm)) return done(tradeStats(current), false);

  const count = norm.match(/^SELECT COUNT\(\*\)(?:::int)? AS ([a-z_][a-z0-9_]*) FROM ([a-z_][a-z0-9_]*)$/i);
  if (count) return done(result([{ [count[1]]: rowsOf(current, count[2]).length }]), false);

  const sum = norm.match(/^SELECT COALESCE\(SUM\(([a-z_][a-z0-9_]*)\), 0\) AS v FROM ([a-z_][a-z0-9_]*)(?: WHERE (.+))?$/i);
  if (sum) {
    const matched = rowsOf(current, sum[2]).filter((row) => whereMatch(sum[3] ?? null, row, params));
    const total = matched.reduce((acc, row) => acc + (Number(row[sum[1]]) || 0), 0);
    return done(result([{ v: total }]), false);
  }

  if (/^INSERT INTO candidates\b/i.test(norm) && /ON CONFLICT/i.test(norm)) return done(upsertCandidate(current, params), true);
  if (/^SELECT \* FROM candidates\b/i.test(norm) && /NOT IN/i.test(norm)) return done(pickCandidate(current, norm), false);

  const peeled = peel(norm);
  const insert = peeled.sql.match(/^INSERT INTO ([a-z_][a-z0-9_]*) \(([^)]+)\) VALUES \((.+)\)$/i);
  if (insert) {
    return done(insertRow(current, insert[1], splitComma(insert[2]), splitComma(insert[3]), params, peeled.returning), true);
  }

  const update = peeled.sql.match(/^UPDATE ([a-z_][a-z0-9_]*) SET ([\s\S]+)$/i);
  if (update) {
    const table = update[1];
    const assignments = splitComma(update[2]);
    const matched = rowsOf(current, table).filter((row) => whereMatch(peeled.where, row, params));
    for (const row of matched) {
      for (const assignment of assignments) {
        const eq = assignment.match(/^([a-z_][a-z0-9_]*)\s*=\s*([\s\S]+)$/i);
        if (!eq) throw new Error(`affectation non gérée: ${assignment}`);
        row[eq[1]] = evalExpr(eq[2], row, params);
      }
    }
    const rows = peeled.returning ? matched.map((row) => ({ [peeled.returning as string]: row[peeled.returning as string] })) : [];
    return done(result(rows, matched.length), true);
  }

  const select = peeled.sql.match(/^SELECT ([\s\S]+) FROM ([a-z_][a-z0-9_]*)$/i);
  if (select) {
    let rows = rowsOf(current, select[2]).filter((row) => whereMatch(peeled.where, row, params));
    if (peeled.order) rows = sortRows(rows, peeled.order);
    if (peeled.limit != null) rows = rows.slice(0, peeled.limit);
    return done(result(rows.map((row) => project(row, select[1]))), false);
  }

  throw new Error(`SQL non géré: ${norm.slice(0, 180)}`);
}

function run<T>(fn: () => T): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export function openFileBook(): {
  query: (sql: string, params?: unknown[]) => Promise<QueryResult>;
  exec: (sql: string) => Promise<void>;
} {
  return {
    query: (sql, params) => run(() => execute(sql, params)),
    exec: async (sql) => {
      const parts = sql
        .split(";")
        .map((part) => part.trim())
        .filter((part) => part.replace(/--[^\n]*/g, "").trim().length > 0);
      for (const part of parts) {
        const body = part.replace(/--[^\n]*/g, "").trim();
        if (/^(CREATE|ALTER|CREATE INDEX)\b/i.test(body)) continue;
        if (/^INSERT INTO (settings|bot_state|cycle_lock)\b/i.test(body)) continue;
        await run(() => execute(part));
      }
    },
  };
}
