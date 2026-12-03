/**
 * src/bookSearch.mjs
 * 知識達依老師找書：書籍／老師檢索核心
 *
 * 零外部套件，僅使用 Node.js 內建模組。
 * 契約來源：ARCHITECTURE.md §2.1
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_PATH = path.resolve(__dirname, '..', 'books-data.json');

/** @typedef {{
 *   bkid: string, category: string, exam: string, series: string,
 *   subject: string, title: string, teacherRaw: string, teachers: string[],
 *   code: string, scope: string, publisher: string, pubDate: string,
 *   memberPrice: number, listPrice: number, cover: string, url: string
 * }} Book */

/** @type {Book[]} */
const BOOKS = JSON.parse(readFileSync(DATA_PATH, 'utf8')).map((book) => ({
  ...book,
  teachers: Array.isArray(book.teachers) && book.teachers.length
    ? [...book.teachers]
    : String(book.teacherRaw || '').split(/[、,，/／]/).map((s) => s.trim()).filter(Boolean),
}));

/** 比對用：去除空白、統一全半形、轉小寫 */
function normalize(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase();
}

/** 去除常見的查詢尾綴（「高維奇老師」→「高維奇」） */
function stripQuerySuffix(value) {
  return String(value ?? '')
    .replace(/(老師的著作|老师的著作|的著作|的書籍|的书籍|老師|老师)$/u, '')
    .trim();
}

/** 清理使用者輸入：去頭尾引號與標點 */
function cleanQuery(value) {
  return String(value ?? '')
    .replace(/^[\s"'「『《【(（]+/u, '')
    .replace(/[\s"'」』》】)）!！?？。.,，、]+$/u, '')
    .trim();
}

/** 回傳全部書籍（淺拷貝陣列，避免外部改動內部資料） */
export function getAllBooks() {
  return BOOKS.slice();
}

/** 老師通訊錄：依著作數降冪，再依 zh-Hant 字順排序 */
export function getTeacherDirectory() {
  /** @type {Map<string, { name: string, count: number, exams: Set<string>, books: Book[] }>} */
  const map = new Map();

  for (const book of BOOKS) {
    for (const name of book.teachers) {
      const key = name.trim();
      if (!key) continue;
      if (!map.has(key)) {
        map.set(key, { name: key, count: 0, exams: new Set(), books: [] });
      }
      const entry = map.get(key);
      entry.count += 1;
      if (book.exam) entry.exams.add(book.exam);
      entry.books.push(book);
    }
  }

  return [...map.values()]
    .map((entry) => ({
      name: entry.name,
      count: entry.count,
      exams: [...entry.exams],
      books: entry.books,
    }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.name.localeCompare(b.name, 'zh-Hant');
    });
}

/**
 * 依老師姓名／考試類別／分類／系列／書名／科目／品號／適用範圍檢索書籍。
 * @param {string} query
 * @returns {{ query: string, matchedTeacher: string | null, books: Book[], total: number }}
 */
export function searchBooks(query) {
  const rawQuery = String(query ?? '').trim();
  const queryText = cleanQuery(rawQuery);
  const compact = normalize(queryText);

  // 空字串：回傳全部書籍
  if (!compact) {
    const all = getAllBooks();
    return { query: rawQuery, matchedTeacher: null, books: all, total: all.length };
  }

  // 1) 老師姓名：精確或部分相符
  const teacherQuery = normalize(stripQuerySuffix(queryText)) || compact;
  const directory = getTeacherDirectory();
  let best = null;

  for (const teacher of directory) {
    const name = normalize(teacher.name);
    if (!name || !teacherQuery) continue;

    let score = 0;
    if (name === teacherQuery) score = 4;
    else if (teacherQuery.includes(name) && name.length >= 2) score = 3;
    else if (name.includes(teacherQuery) && teacherQuery.length >= 2) score = 2;
    if (!score) continue;

    if (
      !best
      || score > best.score
      || (score === best.score && teacher.count > best.teacher.count)
    ) {
      best = { score, teacher };
    }
  }

  if (best) {
    const books = BOOKS.filter((book) => book.teachers.includes(best.teacher.name));
    return {
      query: rawQuery,
      matchedTeacher: best.teacher.name,
      books,
      total: books.length,
    };
  }

  // 2) 考試類別／分類／系列：精確或部分相符
  const taxonomyFields = ['exam', 'category', 'series'];
  const taxonomyBooks = BOOKS.filter((book) => taxonomyFields.some((field) => {
    const value = normalize(book[field]);
    if (!value || compact.length < 2) return false;
    return value === compact || value.includes(compact) || compact.includes(value);
  }));

  if (taxonomyBooks.length) {
    return { query: rawQuery, matchedTeacher: null, books: taxonomyBooks, total: taxonomyBooks.length };
  }

  // 3) 書名／科目／品號／適用範圍關鍵字（忽略空白與大小寫）
  const tokens = String(queryText).split(/[\s\u3000]+/u).map(normalize).filter(Boolean);
  const needles = tokens.length ? tokens : [compact];
  const keywordFields = ['title', 'subject', 'code', 'scope'];

  const keywordBooks = BOOKS.filter((book) => needles.every((needle) => keywordFields.some((field) => (
    normalize(book[field]).includes(needle)
  ))));

  return { query: rawQuery, matchedTeacher: null, books: keywordBooks, total: keywordBooks.length };
}

/**
 * 依書籍編號取得單本書籍。
 * 以 bkid 為主；若傳入品號（code）也接受，方便 LLM 以品號追問。
 * @param {string|number} bkid
 * @returns {Book | null}
 */
export function getBookById(bkid) {
  const key = String(bkid ?? '').trim();
  if (!key) return null;

  const book = BOOKS.find((item) => String(item.bkid) === key)
    || BOOKS.find((item) => normalize(item.code) === normalize(key));

  return book ? { ...book, teachers: [...book.teachers] } : null;
}

/** 多條件交集比對：任一方向包含即命中（至少 2 字元，避免單字誤配） */
function looseMatch(value, needle) {
  const a = normalize(value);
  const b = normalize(needle);
  if (!a || !b) return false;
  if (a === b) return true;
  if (b.length < 2) return false;
  return a.includes(b) || (a.length >= 2 && b.includes(a));
}

/** 相關度分數：老師／科目／書名／品號命中權重較高 */
function relevanceScore(book, params, compactKeyword) {
  let score = 0;

  if (params.teacher) {
    const teacher = normalize(params.teacher);
    if (book.teachers.some((name) => normalize(name) === teacher)) score += 60;
    else if (book.teachers.some((name) => normalize(name).includes(teacher))) score += 40;
  }

  if (params.subject) {
    const subject = normalize(params.subject);
    if (normalize(book.subject) === subject) score += 50;
    else if (normalize(book.subject).includes(subject)) score += 30;
    else if (normalize(book.title).includes(subject)) score += 20;
  }

  if (params.exam_type && normalize(book.exam) === normalize(params.exam_type)) score += 25;
  if (params.series && normalize(book.series) === normalize(params.series)) score += 20;

  if (compactKeyword) {
    const title = normalize(book.title);
    const subject = normalize(book.subject);
    if (title === compactKeyword) score += 80;
    else if (title.includes(compactKeyword)) score += 50;
    if (subject.includes(compactKeyword)) score += 25;
    if (normalize(book.series).includes(compactKeyword)) score += 15;
    if (normalize(book.scope).includes(compactKeyword)) score += 10;
    if (normalize(book.code) === compactKeyword) score += 70;
  }

  return score;
}

/**
 * 結構化查書：多條件交集（老師／考試／書系／科目／關鍵字／預算），
 * 依相關度排序後回傳前 N 本；`total` 為符合條件的總數。
 * @param {{ keyword?: string, teacher?: string, subject?: string,
 *           exam_type?: string, series?: string, max_price?: number|string,
 *           limit?: number|string }} [params]
 * @returns {{ books: Book[], total: number }}
 */
export function searchBooksStructured(params = {}) {
  const options = params && typeof params === 'object' ? params : {};
  const keyword = String(options.keyword ?? '').trim();
  const teacher = String(options.teacher ?? '').trim();
  const subject = String(options.subject ?? '').trim();
  const examType = String(options.exam_type ?? '').trim();
  const series = String(options.series ?? '').trim();

  const maxPriceRaw = Number(options.max_price);
  const maxPrice = Number.isFinite(maxPriceRaw) && maxPriceRaw > 0 ? maxPriceRaw : null;

  const limitRaw = Number(options.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0
    ? Math.min(10, Math.max(1, Math.floor(limitRaw)))
    : 5;

  const compactKeyword = normalize(keyword);
  const tokens = keyword.split(/[\s\u3000]+/u).map(normalize).filter(Boolean);

  const matched = [];

  BOOKS.forEach((book, index) => {
    if (teacher && !book.teachers.some((name) => looseMatch(name, teacher))) return;
    if (subject && !looseMatch(book.subject, subject) && !looseMatch(book.title, subject)) return;
    if (examType && !looseMatch(book.exam, examType)) return;
    if (series && !looseMatch(book.series, series)) return;
    if (maxPrice !== null && !(Number(book.memberPrice) <= maxPrice)) return;

    if (tokens.length) {
      const haystack = normalize([
        book.title, book.subject, book.series, book.exam, book.category,
        book.scope, book.code, book.teacherRaw, ...book.teachers,
      ].join(' '));
      if (!tokens.every((token) => haystack.includes(token))) return;
    }

    matched.push({
      book,
      index,
      score: relevanceScore(book, { teacher, subject, exam_type: examType, series }, compactKeyword),
    });
  });

  matched.sort((a, b) => (b.score - a.score) || (a.index - b.index));

  return {
    books: matched.slice(0, limit).map(({ book }) => ({ ...book, teachers: [...book.teachers] })),
    total: matched.length,
  };
}

export default {
  getAllBooks,
  getTeacherDirectory,
  searchBooks,
  getBookById,
  searchBooksStructured,
};
