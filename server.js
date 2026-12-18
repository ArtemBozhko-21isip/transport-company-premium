'use strict';

/**
 * Сервер сайта транспортной компании.
 * Стек: Node.js + Express + JSON-файлы для заявок и отзывов.
 *
 * Запуск: npm start
 * Переменные окружения: PORT / HOST / NODE_ENV / TRUST_PROXY (например, TRUST_PROXY=1 за Nginx).
 */

const express = require('express');
const path = require('path');
const fs = require('fs/promises');
const fsSync = require('fs');
const crypto = require('crypto');

const app = express();

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const PUBLIC_DIR = path.join(__dirname, 'public');

// Папка данных по умолчанию — ./data рядом с server.js.
// На хостинге с постоянным диском (например, Render Disk) задайте DATA_DIR=/var/data.
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const LEADS_FILE = path.join(DATA_DIR, 'leads.json');
const REVIEWS_FILE = path.join(DATA_DIR, 'reviews.json');

// Доверие к reverse proxy (Nginx/IIS и т. п.) для корректного определения IP
// в ограничителе частоты. По умолчанию выключено: X-Forwarded-For не принимается.
// Пример для одного прокси перед приложением: TRUST_PROXY=1
const TRUST_PROXY = String(process.env.TRUST_PROXY || '').trim();
if (TRUST_PROXY) {
  const hops = Number(TRUST_PROXY);
  if (Number.isInteger(hops) && hops > 0) {
    app.set('trust proxy', hops);
  } else if (TRUST_PROXY === 'true') {
    app.set('trust proxy', 1);
  } else {
    app.set('trust proxy', TRUST_PROXY);
  }
}

// Content Security Policy: только собственные ресурсы, без внешних шрифтов и скриптов.
// 'unsafe-inline' в style-src нужен для атрибутов style="--reveal-delay: ..." в разметке.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://tile.openstreetmap.org",
  "font-src 'self'",
  "connect-src 'self' https://nominatim.openstreetmap.org",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  "manifest-src 'self'"
].join('; ');

// Ограничения длины полей (единые для валидации на сервере)
const FIELD_LIMITS = Object.freeze({
  name: 80,
  phone: 30,
  from: 200,
  to: 200,
  date: 40,
  time: 20,
  passengers: 10,
  carClass: 60,
  comment: 1000
});

// Классы автомобилей, которые принимает форма
const ALLOWED_CAR_CLASSES = new Set([
  '',
  'Эконом',
  'Стандарт',
  'Комфорт',
  'Комфорт+',
  'Бизнес',
  'Минивэн',
  // Старое написание — принимаем для совместимости с ранее открытыми формами
  'Минивен',
  'Не знаю, помогите выбрать'
]);

// Ограничение частоты отправок: не более 8 успешно принятых заявок за 10 минут с одного IP.
//
// В лимит засчитываются ТОЛЬКО реально сохранённые заявки:
//   • невалидные запросы (400) и запросы с honeypot лимит не расходуют;
//   • ошибка записи в файл (500) слот не занимает — он возвращается в лимит;
//   • слот резервируется синхронно ДО записи (bucket.pending), поэтому несколько
//     параллельных запросов не могут одновременно пройти проверку и превысить лимит;
//   • после успешной записи слот фиксируется (pending → count).
//
// Счётчики хранятся в памяти процесса: при перезапуске сервера окно сбрасывается,
// а при нескольких инстансах (кластер/несколько реплик) у каждого свой независимый
// счётчик. Для общего распределённого лимита нужен внешний стор (БД/Redis), который
// не входит в текущую архитектуру проекта.
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 8;
const rateBuckets = new Map();

function getRateBucket(ip) {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now > bucket.resetAt) {
    const fresh = { count: 0, pending: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateBuckets.set(ip, fresh);
    return fresh;
  }
  return bucket;
}

/**
 * Синхронно проверяет лимит и резервирует слот под одну заявку.
 * Вызывается только для валидных заявок (после validateLead) и до любых await,
 * поэтому параллельные запросы не могут обойти лимит.
 * Возвращает null, если лимит исчерпан, иначе — { commit, release }:
 *   commit()  — заявка успешно сохранена (слот засчитывается в лимит);
 *   release() — сохранить не удалось (слот возвращается, лимит не расходуется).
 */
function reserveRateSlot(ip) {
  const bucket = getRateBucket(ip);
  if (bucket.count + bucket.pending >= RATE_LIMIT_MAX) {
    return null;
  }
  bucket.pending += 1;
  let settled = false;
  return {
    commit() {
      if (settled) return;
      settled = true;
      bucket.pending = Math.max(0, bucket.pending - 1);
      bucket.count += 1;
    },
    release() {
      if (settled) return;
      settled = true;
      bucket.pending = Math.max(0, bucket.pending - 1);
    }
  };
}

// ---------------------------------------------------------------------------
// Вспомогательные функции
// ---------------------------------------------------------------------------

function isLoopback(address) {
  if (!address) return false;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function getSocketIp(req) {
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function getClientIp(req) {
  // Если reverse proxy явно настроен через TRUST_PROXY, используем req.ip
  // (Express корректно разберёт X-Forwarded-For с учётом числа доверенных прокси).
  // Без TRUST_PROXY заголовку не доверяем, чтобы клиент не подменил IP.
  if (app.get('trust proxy')) {
    return req.ip || getSocketIp(req);
  }
  return getSocketIp(req);
}

// Периодическая очистка устаревших записей, чтобы Map не разрастался.
// Записи с ещё не завершёнными записями (pending > 0) не удаляем до их завершения.
const rateCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [ip, bucket] of rateBuckets.entries()) {
    if (now > bucket.resetAt && bucket.pending === 0) rateBuckets.delete(ip);
  }
}, RATE_LIMIT_WINDOW_MS);

if (typeof rateCleanupTimer.unref === 'function') {
  rateCleanupTimer.unref();
}

/**
 * Приводит значение к строке и убирает управляющие символы.
 * Возвращает null, если значение не является строкой/числом или превышает лимит.
 */
function readField(value, maxLength) {
  if (value === undefined || value === null) return '';

  if (typeof value !== 'string' && typeof value !== 'number') return null;

  let text = String(value);

  // Управляющие символы, кроме табуляции и перевода строки
  text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();

  if (text.length > maxLength) return null;
  return text;
}

/**
 * Проверяет российский номер телефона.
 * Допускает 10 цифр (начинаются с 9) или 11 цифр (начинаются с 7 или 8).
 * Возвращает нормализованный номер в формате 7XXXXXXXXXX или null.
 */
function normalizePhone(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;

  const digits = String(value).replace(/\D/g, '');

  if (digits.length === 10 && digits.startsWith('9')) {
    return `7${digits}`;
  }

  if (digits.length === 11 && digits.startsWith('8')) {
    return `7${digits.slice(1)}`;
  }

  if (digits.length === 11 && digits.startsWith('7')) {
    return digits;
  }

  return null;
}

/**
 * Сегодняшняя календарная дата в локальном времени сервера: YYYY-MM-DD.
 * Сравнение дат выполняется строками (YYYY-MM-DD), без new Date('YYYY-MM-DD'),
 * который парсится как полночь UTC и в некоторых часовых поясах может сдвигать
 * календарный день.
 */
function getLocalDateIso(now) {
  const d = now || new Date();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

/**
 * Строгая проверка календарной даты в формате YYYY-MM-DD:
 * формат + реальное существование даты (длина месяца, високосные годы).
 * Date.UTC используется только для календарной арифметики (без часового пояса),
 * а все компоненты затем сверяются — поэтому 31 февраля, 29 февраля невисокосного
 * года и т. п. отклоняются.
 */
function isValidCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const [year, month, day] = value.split('-').map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;

  // Годы 0–99 Date.UTC трактует как 1900–1999, поэтому сверка компонентов обязательна.
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/** Строгая проверка времени в формате HH:MM (часы 00–23, минуты 00–59). */
function isValidTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/**
 * Валидация и нормализация заявки.
 * Возвращает { lead } либо { error }.
 */
function validateLead(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Некорректный формат запроса' };
  }

  const name = readField(body.name, FIELD_LIMITS.name);
  const phoneRaw = readField(body.phone, FIELD_LIMITS.phone);
  const from = readField(body.from, FIELD_LIMITS.from);
  const to = readField(body.to, FIELD_LIMITS.to);
  const date = readField(body.date, FIELD_LIMITS.date);
  const time = readField(body.time, FIELD_LIMITS.time);
  const passengers = readField(body.passengers, FIELD_LIMITS.passengers);
  const carClass = readField(body.carClass, FIELD_LIMITS.carClass);
  const comment = readField(body.comment, FIELD_LIMITS.comment);

  // Любое из полей вернуло null — превышена длина или неверный тип
  if (
    [name, phoneRaw, from, to, date, time, passengers, carClass, comment].some(
      (value) => value === null
    )
  ) {
    return { error: 'Проверьте длину полей' };
  }

  // Обязательные поля
  if (name.length < 2) return { error: 'Укажите имя' };
  if (!phoneRaw) return { error: 'Укажите телефон' };
  if (from.length < 2) return { error: 'Укажите место отправления' };
  if (to.length < 2) return { error: 'Укажите место назначения' };

  const phone = normalizePhone(phoneRaw);
  if (!phone) return { error: 'Некорректный номер телефона' };

  // Необязательные поля проверяем только если они заполнены
  if (date) {
    if (!isValidCalendarDate(date)) {
      return { error: 'Некорректная дата. Укажите существующую дату в формате ГГГГ-ММ-ДД' };
    }
    // Сравнение календарных дат строками YYYY-MM-DD: прошлые даты запрещены, сегодняшняя разрешена
    if (date < getLocalDateIso()) {
      return { error: 'Дата поездки не может быть в прошлом' };
    }
  }

  if (time && !isValidTime(time)) {
    return { error: 'Некорректное время. Укажите время в формате ЧЧ:ММ (от 00:00 до 23:59)' };
  }

  if (passengers) {
    if (!/^\d{1,2}$/.test(passengers)) return { error: 'Некорректное количество пассажиров' };
    const count = Number(passengers);
    if (count < 1 || count > 99) return { error: 'Некорректное количество пассажиров' };
  }

  if (!ALLOWED_CAR_CLASSES.has(carClass)) {
    return { error: 'Неизвестный класс автомобиля' };
  }

  return {
    lead: {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      name,
      phone,
      from,
      to,
      date,
      time,
      passengers,
      carClass,
      comment
    }
  };
}

// ---------------------------------------------------------------------------
// Работа с JSON-файлами данных (заявки и отзывы)
// ---------------------------------------------------------------------------

/**
 * Читает JSON-массив, устойчиво к UTF-8 BOM (например, если файл редактировали в Блокноте).
 */
function parseJsonArray(raw, fileName) {
  const normalized = String(raw).replace(/^\uFEFF/, '');
  const parsed = JSON.parse(normalized);
  if (!Array.isArray(parsed)) {
    throw new Error(`${fileName} должен содержать массив`);
  }
  return parsed;
}

/**
 * Создаёт JSON-файл со значением [] при отсутствии.
 * Повреждённый файл сохраняет в резервную копию .corrupt-*.bak и пересоздаёт.
 */
async function ensureJsonArrayStorage(filePath, label) {
  await fs.mkdir(DATA_DIR, { recursive: true });

  try {
    await fs.access(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      await fs.writeFile(filePath, '[]\n', 'utf8');
      return;
    }
    throw error;
  }

  try {
    const raw = await fs.readFile(filePath, 'utf8');
    parseJsonArray(raw, path.basename(filePath));
  } catch (error) {
    const backupPath = `${filePath}.corrupt-${Date.now()}.bak`;
    console.error(`${label}: файл повреждён (${error.message}). Резервная копия: ${backupPath}`);
    await fs.rename(filePath, backupPath);
    await fs.writeFile(filePath, '[]\n', 'utf8');
  }
}

// ---------------------------------------------------------------------------
// Отзывы (data/reviews.json) — публичный блок на главной
// ---------------------------------------------------------------------------

/**
 * Безопасно приводит публичное текстовое поле отзыва к строке и ограничивает длину.
 * В отличие от заявок, слишком длинный текст отзыва не отбрасывается, а обрезается.
 */
function cleanReviewText(value, maxLength) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

/**
 * Оставляет в отзыве только безопасные публичные поля и ограничивает длины.
 */
function sanitizeReview(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const text = cleanReviewText(raw.text, 1500);
  if (!text) return null;

  const author = cleanReviewText(raw.author, 80) || 'Клиент';
  const source = cleanReviewText(raw.source, 40) || 'Авито';
  const date = cleanReviewText(raw.date, 20);
  const sourceUrlRaw = cleanReviewText(raw.sourceUrl, 500);
  const sourceUrl = /^https?:\/\//i.test(sourceUrlRaw) ? sourceUrlRaw : '';

  let rating = null;
  if (raw.rating !== undefined && raw.rating !== null && raw.rating !== '') {
    const numeric = Number(raw.rating);
    if (Number.isFinite(numeric) && numeric >= 1 && numeric <= 5) {
      rating = Math.round(numeric * 10) / 10;
    }
  }

  return { author, rating, date, text, source, sourceUrl };
}

function normalizeReviewsList(data) {
  if (!Array.isArray(data)) return [];
  const reviews = [];
  for (const item of data) {
    const review = sanitizeReview(item);
    if (review) reviews.push(review);
    if (reviews.length >= 50) break;
  }
  return reviews;
}

// Очередь записи: заявки сохраняются строго последовательно,
// поэтому одновременные запросы не затирают друг друга.
let writeQueue = Promise.resolve();

function appendLeadToFile(lead) {
  const task = writeQueue.then(async () => {
    let leads = [];

    try {
      const raw = await fs.readFile(LEADS_FILE, 'utf8');
      leads = parseJsonArray(raw, 'leads.json');
    } catch (error) {
      if (error.code !== 'ENOENT') {
        // Повреждённый файл не перезаписываем молча: сохраняем копию
        if (error instanceof SyntaxError) {
          const backupPath = `${LEADS_FILE}.corrupt-${Date.now()}.bak`;
          await fs.rename(LEADS_FILE, backupPath).catch(() => {});
          console.error(`Файл заявок повреждён, создана копия: ${backupPath}`);
          leads = [];
        } else {
          throw error;
        }
      }
    }

    leads.push(lead);

    const temporaryFile = `${LEADS_FILE}.tmp`;
    await fs.writeFile(temporaryFile, `${JSON.stringify(leads, null, 2)}\n`, 'utf8');
    await fs.rename(temporaryFile, LEADS_FILE);

    return leads.length;
  });

  // Очередь не должна «залипать» после ошибки отдельной записи
  writeQueue = task.catch(() => {});
  return task;
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  next();
});

app.use(express.json({ limit: '20kb', strict: true }));

// Раздача статики. extensions: ['html'] позволяет открывать /services вместо /services.html.
// У статических файлов нет хеша в имени, поэтому долгий max-age после деплоя оставлял бы
// у посетителей старые JS/CSS/JSON. Отдаём no-cache + ETag: браузер каждый раз
// ревалидирует файл и получает 304, если он не изменился.
app.use(
  express.static(PUBLIC_DIR, {
    extensions: ['html'],
    etag: true,
    lastModified: true,
    maxAge: 0,
    setHeaders(res) {
      res.setHeader('Cache-Control', IS_PRODUCTION ? 'no-cache' : 'no-store');
    }
  })
);

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

app.post('/api/lead', async (req, res) => {
  const ip = getClientIp(req);
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  // Honeypot: скрытое поле «website» обычные пользователи не видят и не заполняют.
  // Боту отвечаем как обычно, но заявку не сохраняем и лимит обычных клиентов не расходуем.
  const honeypot = typeof body.website === 'string' ? body.website.trim() : '';
  if (honeypot) {
    console.warn('Заявка отклонена honeypot-полем');
    return res.json({ success: true, message: 'Заявка успешно принята' });
  }

  // Валидация до лимита: невалидные запросы не расходуют лимит успешных заявок.
  // В ответе 400 возвращаем понятную причину (сообщение из validateLead).
  const { lead, error } = validateLead(body);

  if (error) {
    return res.status(400).json({
      success: false,
      message: error
    });
  }

  // Лимит расходуют только валидные заявки. Слот резервируется синхронно (до await),
  // поэтому параллельные запросы не могут обойти ограничение.
  const slot = reserveRateSlot(ip);
  if (!slot) {
    return res.status(429).json({
      success: false,
      message: 'Слишком много заявок. Попробуйте позже или напишите нам в мессенджер.'
    });
  }

  try {
    await appendLeadToFile(lead);
    slot.commit(); // заявка сохранена — слот засчитан в лимит

    console.log('=== НОВАЯ ЗАЯВКА ===', lead);

    // TODO: ИНТЕГРАЦИЯ С TELEGRAM BOT API
    // Токен и chat_id храните только на сервере, в переменных окружения:
    //   TELEGRAM_BOT_TOKEN=...   (токен от @BotFather)
    //   TELEGRAM_CHAT_ID=...     (id чата/канала менеджеров)
    // Отправка выполняется запросом:
    //   POST https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/sendMessage
    //   { chat_id: TELEGRAM_CHAT_ID, text: "Новая заявка ..." }
    // Никогда не размещайте токен в public/assets/js/config.js или в HTML.
    //
    // TODO: ПЕРЕХОД НА БАЗУ ДАННЫХ
    // Для перехода на PostgreSQL/MySQL/SQLite замените appendLeadToFile()
    // на вызов ORM/драйвера; структура объекта lead остаётся той же.

    return res.json({ success: true, message: 'Заявка успешно принята' });
  } catch (fileError) {
    // Заявка не сохранена — слот возвращается, ошибка записи не расходует лимит
    slot.release();
    console.error('Ошибка сохранения заявки:', fileError.message);
    return res.status(500).json({
      success: false,
      message: 'Не удалось отправить заявку'
    });
  }
});

// Просмотр заявок только для локальной отладки.
// В production маршрут отключён; с других устройств недоступен.
app.get('/api/leads', async (req, res) => {
  // Проверяем именно сокет, а не X-Forwarded-For: даже с TRUST_PROXY
  // отладочный маршрут доступен только с этого же компьютера.
  const socketIp = getSocketIp(req);

  if (IS_PRODUCTION || !isLoopback(socketIp)) {
    return res.status(404).json({ success: false, message: 'Не найдено' });
  }

  try {
    const raw = await fs.readFile(LEADS_FILE, 'utf8');
    const leads = parseJsonArray(raw, 'leads.json');
    return res.json({
      success: true,
      count: leads.length,
      leads
    });
  } catch (readError) {
    console.error('Ошибка чтения заявок:', readError.message);
    return res.status(500).json({ success: false, message: 'Не удалось прочитать заявки' });
  }
});

// Публичные отзывы для блока на главной (data/reviews.json).
// Если файл пуст, отсутствует или повреждён — возвращаем пустой список,
// и на сайте остаются демонстрационные отзывы (fallback).
app.get('/api/reviews', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  try {
    const raw = await fs.readFile(REVIEWS_FILE, 'utf8');
    const reviews = normalizeReviewsList(parseJsonArray(raw, 'reviews.json'));
    return res.json({ success: true, count: reviews.length, reviews });
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('Ошибка чтения отзывов:', error.message);
    }
    return res.json({ success: true, count: 0, reviews: [] });
  }
});

// Неизвестные API-маршруты — только JSON, без внутренних подробностей
app.use('/api', (req, res) => {
  res.status(404).json({ success: false, message: 'Не найдено' });
});

// Страница 404 для остальных адресов
app.use((req, res) => {
  res.status(404).sendFile(path.join(PUBLIC_DIR, '404.html'));
});

// Обработчик ошибок: клиенту не показываем внутренние детали
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ success: false, message: 'Не удалось отправить заявку' });
  }

  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ success: false, message: 'Не удалось отправить заявку' });
  }

  console.error('Необработанная ошибка сервера:', err.message);

  if (req.path.startsWith('/api/')) {
    return res.status(500).json({ success: false, message: 'Не удалось отправить заявку' });
  }

  return res.status(500).send('Внутренняя ошибка сервера');
});

// ---------------------------------------------------------------------------
// Запуск
// ---------------------------------------------------------------------------

async function start() {
  try {
    await ensureJsonArrayStorage(LEADS_FILE, 'Заявки');
    await ensureJsonArrayStorage(REVIEWS_FILE, 'Отзывы');
  } catch (error) {
    console.error('Не удалось подготовить файлы данных:', error.message);
    process.exit(1);
  }

  if (!fsSync.existsSync(LEADS_FILE) || !fsSync.existsSync(REVIEWS_FILE)) {
    console.error('Файлы данных не найдены после инициализации');
    process.exit(1);
  }

  const server = app.listen(PORT, HOST, () => {
    console.log('==============================================');
    console.log(' Сайт транспортной компании запущен');
    console.log(` Локальный адрес: http://localhost:${PORT}`);
    console.log(` Режим: ${IS_PRODUCTION ? 'production' : 'development'}`);
    console.log(` Заявки: ${LEADS_FILE}`);
    console.log(` Отзывы: ${REVIEWS_FILE}`);
    console.log(` Trust proxy: ${TRUST_PROXY || 'выключен'}`);
    console.log('==============================================');
  });

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Порт ${PORT} уже занят. Остановите другой процесс или задайте PORT=3001.`);
    } else {
      console.error('Ошибка запуска сервера:', error.message);
    }
    process.exit(1);
  });
}

start();
