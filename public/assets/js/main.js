/**
 * main.js — вся интерактивность сайта без сторонних библиотек.
 *
 * Содержание:
 *  1. Подстановка данных из config.js
 *  2. Шапка и мобильное меню
 *  3. Плавная прокрутка и выбор класса автомобиля
 *  4. Появление секций (IntersectionObserver) и счётчики
 *  5. Формы заявок: валидация, отправка на /api/lead, WhatsApp
 */

(function () {
  'use strict';

  document.documentElement.classList.add('js');

  var CONFIG = window.SITE_CONFIG || {};
  var reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  // Латинские ключи для URL (?class=business) → значения option в форме
  var CAR_CLASS_BY_KEY = {
    'economy': 'Эконом',
    'standard': 'Стандарт',
    'comfort': 'Комфорт',
    'comfort-plus': 'Комфорт+',
    'business': 'Бизнес',
    'minivan': 'Минивэн',
    'unknown': 'Не знаю, помогите выбрать'
  };

  var PHONE_PLACEHOLDER = '+7 (999) 123-45-67';
  var COMPANY_PLACEHOLDER = '[НАЗВАНИЕ КОМПАНИИ]';

  // -------------------------------------------------------------------------
  // Утилиты
  // -------------------------------------------------------------------------

  function $(selector, scope) {
    return (scope || document).querySelector(selector);
  }

  function $$(selector, scope) {
    return Array.prototype.slice.call((scope || document).querySelectorAll(selector));
  }

  function prefersReducedMotion() {
    return reduceMotionQuery.matches;
  }

  function getLocalDateIso(date) {
    var d = date || new Date();
    var month = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + month + '-' + day;
  }

  // -------------------------------------------------------------------------
  // 1. Ссылки и подстановка конфигурации
  // -------------------------------------------------------------------------

  function buildPhoneHref() {
    if (CONFIG.phoneHref && String(CONFIG.phoneHref).indexOf('tel:') === 0) {
      return CONFIG.phoneHref;
    }
    var cleaned = String(CONFIG.phoneDisplay || '').replace(/[^\d+]/g, '');
    return cleaned ? 'tel:' + cleaned : 'tel:';
  }

  function buildWhatsAppUrl(message) {
    var number = String(CONFIG.whatsappNumber || '').replace(/[^\dXx]/g, '');
    var text = message == null ? String(CONFIG.whatsappMessage || '') : String(message);
    var url = 'https://wa.me/' + number;
    if (text) {
      url += '?text=' + encodeURIComponent(text);
    }
    return url;
  }

  function buildTelegramUrl() {
    var username = String(CONFIG.telegramUsername || '').replace(/^@+/, '').trim();
    return 'https://t.me/' + encodeURIComponent(username);
  }

  function replaceCompanyPlaceholder(value) {
    if (!CONFIG.companyName || CONFIG.companyName === COMPANY_PLACEHOLDER) {
      return value;
    }
    return String(value).split(COMPANY_PLACEHOLDER).join(CONFIG.companyName);
  }

  function applyDefaultValues(scope) {
    $$('[data-config-value]', scope).forEach(function (el) {
      var key = el.getAttribute('data-config-value');
      if (key && CONFIG[key] != null && !el.value) {
        el.value = String(CONFIG[key]);
      }
    });
  }

  function applyConfig() {
    // Текстовые подстановки
    $$('[data-config]').forEach(function (el) {
      var key = el.getAttribute('data-config');
      if (key && CONFIG[key] != null) {
        el.textContent = String(CONFIG[key]);
      }
    });

    // Placeholder из конфигурации
    $$('[data-config-placeholder]').forEach(function (el) {
      var key = el.getAttribute('data-config-placeholder');
      if (key && CONFIG[key] != null) {
        el.setAttribute('placeholder', String(CONFIG[key]));
      }
    });

    // Значения по умолчанию (например, город в поле «Откуда»)
    applyDefaultValues(document);

    // Ссылки
    var phoneHref = buildPhoneHref();
    $$('[data-phone-link]').forEach(function (el) {
      el.setAttribute('href', phoneHref);
    });

    var waHref = buildWhatsAppUrl(null);
    $$('[data-whatsapp-link]').forEach(function (el) {
      var customMessage = el.getAttribute('data-wa-message');
      el.setAttribute('href', customMessage ? buildWhatsAppUrl(customMessage) : waHref);
      if (!el.hasAttribute('target')) el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    });

    var tgHref = buildTelegramUrl();
    $$('[data-telegram-link]').forEach(function (el) {
      el.setAttribute('href', tgHref);
      if (!el.hasAttribute('target')) el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    });

    // Ссылка на профиль/отзывы Авито (показывается, только если указана в config.js)
    var avitoReviewsUrl = String(CONFIG.avitoReviewsUrl || '').trim();
    var hasAvitoReviewsUrl = /^https?:\/\//i.test(avitoReviewsUrl);
    $$('[data-avito-reviews-link]').forEach(function (el) {
      if (hasAvitoReviewsUrl) {
        el.setAttribute('href', avitoReviewsUrl);
        el.hidden = false;
      } else {
        el.hidden = true;
      }
    });

    // Название компании в title, meta и Open Graph
    if (CONFIG.companyName && CONFIG.companyName !== COMPANY_PLACEHOLDER) {
      document.title = replaceCompanyPlaceholder(document.title);
      $$('meta[content]').forEach(function (meta) {
        var content = meta.getAttribute('content');
        if (content && content.indexOf(COMPANY_PLACEHOLDER) !== -1) {
          meta.setAttribute('content', replaceCompanyPlaceholder(content));
        }
      });
    }

    // Alt логотипа соответствует названию компании
    if (CONFIG.companyName) {
      $$('.brand__logo').forEach(function (img) {
        img.setAttribute('alt', String(CONFIG.companyName));
      });
    }

    // Текущий год в копирайте
    $$('[data-current-year]').forEach(function (el) {
      el.textContent = String(new Date().getFullYear());
    });
  }

  // -------------------------------------------------------------------------
  // 2. Шапка и мобильное меню
  // -------------------------------------------------------------------------

  var navController = null;

  function initHeader() {
    var header = $('[data-header]');
    if (!header) return;

    function updateHeader() {
      header.classList.toggle('is-scrolled', window.scrollY > 24);
    }

    updateHeader();
    window.addEventListener('scroll', updateHeader, { passive: true });
  }

  function initMobileNav() {
    var toggle = $('[data-nav-toggle]');
    var nav = $('[data-nav]');
    var overlay = $('[data-nav-overlay]');
    var closeBtn = $('[data-nav-close]');

    if (!toggle || !nav) return;

    var isOpen = false;
    var lastFocused = null;

    function getFocusable() {
      var items = [toggle];
      $$('a[href], button:not([disabled])', nav).forEach(function (el) {
        items.push(el);
      });
      return items.filter(function (el) {
        return el.offsetParent !== null || el === toggle;
      });
    }

    function openNav() {
      if (isOpen) return;
      isOpen = true;
      lastFocused = document.activeElement;
      nav.classList.add('is-open');
      if (overlay) overlay.classList.add('is-visible');
      document.body.classList.add('nav-open');
      toggle.setAttribute('aria-expanded', 'true');
      toggle.setAttribute('aria-label', 'Закрыть меню');

      window.setTimeout(function () {
        var firstLink = $('a[href]', nav);
        if (firstLink) firstLink.focus({ preventScroll: true });
      }, 120);
    }

    function closeNav(returnFocus) {
      if (!isOpen) return;
      isOpen = false;
      nav.classList.remove('is-open');
      if (overlay) overlay.classList.remove('is-visible');
      document.body.classList.remove('nav-open');
      toggle.setAttribute('aria-expanded', 'false');
      toggle.setAttribute('aria-label', 'Открыть меню');

      if (returnFocus !== false) {
        var target = lastFocused && typeof lastFocused.focus === 'function' ? lastFocused : toggle;
        target.focus({ preventScroll: true });
      }
    }

    navController = { close: closeNav, isOpen: function () { return isOpen; } };

    toggle.addEventListener('click', function () {
      if (isOpen) closeNav(true);
      else openNav();
    });

    if (overlay) {
      overlay.addEventListener('click', function () { closeNav(true); });
    }

    if (closeBtn) {
      closeBtn.addEventListener('click', function () { closeNav(true); });
    }

    // Закрытие при выборе страницы/якоря в меню
    $$('a[href]', nav).forEach(function (link) {
      link.addEventListener('click', function () {
        closeNav(false);
      });
    });

    document.addEventListener('keydown', function (event) {
      if (!isOpen) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        closeNav(true);
        return;
      }

      if (event.key === 'Tab') {
        var focusable = getFocusable();
        if (!focusable.length) return;
        var first = focusable[0];
        var last = focusable[focusable.length - 1];

        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    });

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(function () {
        if (window.innerWidth > 980 && isOpen) closeNav(false);
      }, 120);
    });
  }

  // -------------------------------------------------------------------------
  // 3. Плавная прокрутка и выбор класса автомобиля
  // -------------------------------------------------------------------------

  function getHeaderOffset() {
    var header = $('[data-header]');
    return header ? header.offsetHeight : 0;
  }

  function scrollToElement(element, updateHash) {
    if (!element) return;

    var top = element.getBoundingClientRect().top + window.pageYOffset - getHeaderOffset() - 18;
    top = Math.max(top, 0);

    window.scrollTo({
      top: top,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth'
    });

    if (updateHash && element.id) {
      var hash = '#' + element.id;
      if (window.location.hash !== hash) {
        if (window.history && window.history.pushState) {
          window.history.pushState(null, '', window.location.pathname + window.location.search + hash);
        } else {
          window.location.hash = hash;
        }
      }
    }
  }

  function highlightForm() {
    var card = $('.form-card');
    if (!card) return;
    card.classList.remove('is-highlighted');
    // Перезапуск CSS-анимации подсветки
    void card.offsetWidth;
    card.classList.add('is-highlighted');
    window.setTimeout(function () { card.classList.remove('is-highlighted'); }, 2200);
  }

  function setCarClass(value) {
    var found = false;
    $$('select[name="carClass"]').forEach(function (select) {
      var hasOption = Array.prototype.some.call(select.options, function (option) {
        return option.value === value;
      });
      if (hasOption) {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        found = true;
      }
    });
    return found;
  }

  function resolveCarClassLabel(raw) {
    if (!raw) return null;
    var normalized = String(raw).trim().toLowerCase();
    if (CAR_CLASS_BY_KEY[normalized]) return CAR_CLASS_BY_KEY[normalized];
    var values = Object.keys(CAR_CLASS_BY_KEY).map(function (key) { return CAR_CLASS_BY_KEY[key]; });
    for (var i = 0; i < values.length; i += 1) {
      if (values[i].toLowerCase() === normalized) return values[i];
    }
    return null;
  }

  function applyCarClassFromUrl() {
    var params = new URLSearchParams(window.location.search);
    var label = resolveCarClassLabel(params.get('class'));
    if (!label) return false;
    return setCarClass(label);
  }

  function initSmoothScroll() {
    document.addEventListener('click', function (event) {
      var link = event.target.closest ? event.target.closest('a[href]') : null;
      if (!link) return;
      if (link.hasAttribute('data-phone-link') || link.hasAttribute('data-whatsapp-link') || link.hasAttribute('data-telegram-link')) return;
      if (link.target === '_blank' || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;

      var href = link.getAttribute('href') || '';
      var hashIndex = href.indexOf('#');
      if (hashIndex === -1) return;

      var hash = href.slice(hashIndex);
      if (hash.length < 2) return;

      var url;
      try {
        url = new URL(link.href, window.location.href);
      } catch (error) {
        return;
      }

      // Обрабатываем только ссылки, ведущие на текущую страницу
      if (url.pathname !== window.location.pathname) return;

      var id = decodeURIComponent(hash.slice(1));
      var target = document.getElementById(id);
      if (!target) return;

      event.preventDefault();

      // Если в ссылке есть ?class=..., применяем класс автомобиля
      if (url.search) {
        var params = new URLSearchParams(url.search);
        var label = resolveCarClassLabel(params.get('class'));
        if (label) setCarClass(label);
        if (url.search !== window.location.search && window.history && window.history.pushState) {
          window.history.pushState(null, '', url.pathname + url.search + hash);
        }
      }

      if (navController && navController.isOpen()) navController.close(false);
      scrollToElement(target, true);

      if (id === 'lead-form') highlightForm();
    });

    // Переход по прямой ссылке с якорем (например, с fleet.html на
    // index.html?class=business#lead-form): выравниваем цель с учётом
    // фиксированной шапки после загрузки шрифтов и изображений.
    if (window.location.hash && window.location.hash.length > 1) {
      var initialTarget = document.getElementById(decodeURIComponent(window.location.hash.slice(1)));

      if (initialTarget) {
        var userInteracted = false;
        var cancelInitialAlign = function () { userInteracted = true; };
        window.addEventListener('wheel', cancelInitialAlign, { passive: true, once: true });
        window.addEventListener('touchstart', cancelInitialAlign, { passive: true, once: true });
        window.addEventListener('keydown', function (event) {
          if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].indexOf(event.key) !== -1) {
            cancelInitialAlign();
          }
        }, { once: true });

        var alignInitialTarget = function () {
          if (userInteracted) return;
          var top = initialTarget.getBoundingClientRect().top + window.pageYOffset - getHeaderOffset() - 18;
          top = Math.max(top, 0);
          var root = document.documentElement;
          var previousBehavior = root.style.scrollBehavior;
          root.style.scrollBehavior = 'auto';
          window.scrollTo(0, top);
          root.style.scrollBehavior = previousBehavior;
        };

        var runInitialAlign = function () {
          if (userInteracted) return;
          alignInitialTarget();
          if (initialTarget.id === 'lead-form') highlightForm();
        };

        runInitialAlign();
        window.setTimeout(runInitialAlign, 80);

        var scheduleAfterLoad = function () {
          runInitialAlign();
          window.setTimeout(runInitialAlign, 120);
          if (document.fonts && document.fonts.ready) {
            document.fonts.ready.then(function () {
              window.setTimeout(runInitialAlign, 60);
            });
          }
        };

        if (document.readyState === 'complete') {
          scheduleAfterLoad();
        } else {
          window.addEventListener('load', scheduleAfterLoad);
        }
      }
    }

    // Кнопки «Выбрать этот класс» внутри страницы (если появятся)
    $$('[data-select-class]').forEach(function (btn) {
      btn.addEventListener('click', function (event) {
        var key = btn.getAttribute('data-select-class');
        var label = resolveCarClassLabel(key) || key;
        if (setCarClass(label)) {
          var form = $('#lead-form');
          if (form) {
            event.preventDefault();
            scrollToElement(form, true);
            highlightForm();
          }
        }
      });
    });
  }

  // -------------------------------------------------------------------------
  // 4. Появление секций и анимация счётчиков
  // -------------------------------------------------------------------------

  function initReveal() {
    var elements = $$('.reveal');
    if (!elements.length) return;

    if (prefersReducedMotion() || !('IntersectionObserver' in window)) {
      elements.forEach(function (el) { el.classList.add('is-visible'); });
      return;
    }

    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    }, {
      threshold: 0.12,
      rootMargin: '0px 0px -6% 0px'
    });

    elements.forEach(function (el) { observer.observe(el); });
  }

  function animateCounter(el) {
    var target = Number(el.getAttribute('data-counter'));
    if (!isFinite(target)) return;

    var suffix = el.getAttribute('data-counter-suffix') || '';
    var prefix = el.getAttribute('data-counter-prefix') || '';
    var duration = 1300;
    var startTime = null;

    if (prefersReducedMotion()) {
      el.textContent = prefix + target + suffix;
      return;
    }

    function step(timestamp) {
      if (startTime === null) startTime = timestamp;
      var progress = Math.min((timestamp - startTime) / duration, 1);
      var eased = 1 - Math.pow(1 - progress, 3);
      var current = Math.round(target * eased);
      el.textContent = prefix + current + suffix;
      if (progress < 1) {
        window.requestAnimationFrame(step);
      }
    }

    el.textContent = prefix + '0' + suffix;
    window.requestAnimationFrame(step);
  }

  function initCounters() {
    var counters = $$('[data-counter]');
    if (!counters.length) return;

    if (prefersReducedMotion() || !('IntersectionObserver' in window)) {
      return; // В разметке уже стоит итоговое значение
    }

    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          animateCounter(entry.target);
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.6 });

    counters.forEach(function (el) { observer.observe(el); });
  }

  // -------------------------------------------------------------------------
  // 4.1. Отзывы из data/reviews.json (полуавтоматическая загрузка с Авито)
  // -------------------------------------------------------------------------

  function formatReviewDate(value) {
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
    if (!match) return String(value || '').trim();
    return match[3] + '.' + match[2] + '.' + match[1];
  }

  function createSvgIcon(name) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#' + name);
    svg.appendChild(use);
    return svg;
  }

  function isSafeHttpUrl(value) {
    return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
  }

  function normalizeReview(raw) {
    if (!raw || typeof raw !== 'object') return null;

    var text = typeof raw.text === 'string' ? raw.text.trim() : '';
    if (!text) return null;

    var author = typeof raw.author === 'string' && raw.author.trim() ? raw.author.trim() : 'Клиент';
    var source = typeof raw.source === 'string' && raw.source.trim() ? raw.source.trim() : 'Авито';
    var date = typeof raw.date === 'string' ? raw.date.trim() : '';
    var rating = Number(raw.rating);
    if (!isFinite(rating) || rating < 1 || rating > 5) rating = null;

    return {
      author: author.slice(0, 80),
      text: text.slice(0, 1500),
      date: date.slice(0, 20),
      source: source.slice(0, 40),
      rating: rating,
      sourceUrl: isSafeHttpUrl(raw.sourceUrl) ? raw.sourceUrl.trim() : ''
    };
  }

  function buildReviewCard(review, index) {
    var card = document.createElement('article');
    card.className = 'review-card';

    var top = document.createElement('div');
    top.className = 'review-card__top';

    var isAvito = /авито|avito/i.test(review.source);
    var badge = document.createElement('span');
    badge.className = 'review-card__badge';
    badge.textContent = isAvito ? 'Отзыв с Авито' : 'Отзыв клиента';
    top.appendChild(badge);

    if (review.rating) {
      var rating = document.createElement('span');
      rating.className = 'review-card__rating';
      rating.setAttribute('aria-label', 'Оценка ' + review.rating + ' из 5');
      rating.appendChild(createSvgIcon('i-star'));
      rating.appendChild(document.createTextNode(review.rating.toFixed(1).replace('.', ',')));
      top.appendChild(rating);
    }
    card.appendChild(top);

    var text = document.createElement('p');
    text.className = 'review-card__text';
    text.textContent = review.text;
    card.appendChild(text);

    var meta = document.createElement('footer');
    meta.className = 'review-card__meta';

    var number = document.createElement('span');
    number.className = 'review-card__index';
    number.setAttribute('aria-hidden', 'true');
    number.textContent = String(index + 1).padStart(2, '0');
    meta.appendChild(number);

    var info = document.createElement('div');
    var author = document.createElement('strong');
    author.textContent = review.author;
    info.appendChild(author);

    var sub = document.createElement('span');
    var dateText = review.date ? formatReviewDate(review.date) : '';

    if (review.sourceUrl) {
      if (dateText) sub.appendChild(document.createTextNode(dateText + ' · '));
      var sourceLink = document.createElement('a');
      sourceLink.className = 'review-card__source';
      sourceLink.href = review.sourceUrl;
      sourceLink.target = '_blank';
      sourceLink.rel = 'noopener noreferrer';
      sourceLink.textContent = review.source || 'Источник';
      sub.appendChild(sourceLink);
    } else {
      sub.textContent = [dateText, review.source || 'Отзыв клиента'].filter(Boolean).join(' · ');
    }
    info.appendChild(sub);
    meta.appendChild(info);
    card.appendChild(meta);

    return card;
  }

  function renderReviews(grid, reviews) {
    var fragment = document.createDocumentFragment();
    reviews.forEach(function (review, index) {
      fragment.appendChild(buildReviewCard(review, index));
    });
    grid.replaceChildren(fragment);

    var disclaimer = $('[data-reviews-disclaimer]');
    if (disclaimer) disclaimer.hidden = true;
  }

  function initReviews() {
    var grid = $('[data-reviews-grid]');
    if (!grid || typeof window.fetch !== 'function') return;

    // Если data/reviews.json пуст или недоступен — на странице остаются
    // демонстрационные отзывы (статичный fallback), ничего не ломается.
    fetch('/api/reviews', {
      headers: { 'Accept': 'application/json' },
      cache: 'no-store'
    })
      .then(function (response) {
        return response.ok ? response.json() : null;
      })
      .then(function (payload) {
        if (!payload || !payload.success || !Array.isArray(payload.reviews)) return;

        var reviews = [];
        for (var i = 0; i < payload.reviews.length && reviews.length < 6; i += 1) {
          var review = normalizeReview(payload.reviews[i]);
          if (review) reviews.push(review);
        }

        if (reviews.length) renderReviews(grid, reviews);
      })
      .catch(function () {
        // Сеть недоступна — оставляем демонстрационные отзывы
      });
  }

  // -------------------------------------------------------------------------
  // 4.2. FAQ: плавное раскрытие и закрытие пунктов (на базе <details>)
  // -------------------------------------------------------------------------

  function initFaq() {
    var items = $$('.faq-item');
    if (!items.length) return;

    function setInstant(item, open) {
      var answer = $('.faq-item__answer', item);
      var summary = $('.faq-item__question', item);
      item.open = open;
      item.classList.remove('is-animating');
      if (answer) {
        answer.style.height = '';
        answer.style.opacity = '';
        answer.style.overflow = '';
      }
      if (summary) summary.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    items.forEach(function (item) {
      var summary = $('.faq-item__question', item);
      var answer = $('.faq-item__answer', item);
      if (!summary || !answer) return;

      // Состояние для скринридеров синхронизируем с реальным состоянием <details>
      summary.setAttribute('aria-expanded', item.open ? 'true' : 'false');

      summary.addEventListener('click', function (event) {
        event.preventDefault();
        if (item.classList.contains('is-animating')) return;

        if (prefersReducedMotion()) {
          var willOpen = !item.open;
          items.forEach(function (other) {
            if (other !== item && other.open) setInstant(other, false);
          });
          setInstant(item, willOpen);
          return;
        }

        items.forEach(function (other) {
          if (other !== item && other.open) setInstant(other, false);
        });

        if (item.open) {
          // Плавное закрытие: от текущей высоты к нулю
          var startHeight = answer.offsetHeight;
          var finishClose = function () {
            if (!item.classList.contains('is-animating') || !item.open) return;
            answer.removeEventListener('transitionend', onCloseEnd);
            window.clearTimeout(fallbackId);
            setInstant(item, false);
          };
          var onCloseEnd = function (e) {
            if (e.target !== answer || e.propertyName !== 'height') return;
            finishClose();
          };
          item.classList.add('is-animating');
          answer.style.overflow = 'hidden';
          answer.style.height = startHeight + 'px';
          void answer.offsetWidth;
          answer.style.height = '0px';
          answer.style.opacity = '0';
          answer.addEventListener('transitionend', onCloseEnd);
          var fallbackId = window.setTimeout(finishClose, 420);
        } else {
          // Плавное открытие: от нуля к высоте содержимого
          item.open = true;
          summary.setAttribute('aria-expanded', 'true');
          var targetHeight = answer.scrollHeight;
          var finishOpen = function () {
            if (!item.classList.contains('is-animating')) return;
            answer.removeEventListener('transitionend', onOpenEnd);
            window.clearTimeout(fallbackId);
            item.classList.remove('is-animating');
            answer.style.height = '';
            answer.style.opacity = '';
            answer.style.overflow = '';
          };
          var onOpenEnd = function (e) {
            if (e.target !== answer || e.propertyName !== 'height') return;
            finishOpen();
          };
          item.classList.add('is-animating');
          answer.style.overflow = 'hidden';
          answer.style.height = '0px';
          answer.style.opacity = '0';
          void answer.offsetWidth;
          answer.style.height = targetHeight + 'px';
          answer.style.opacity = '1';
          answer.addEventListener('transitionend', onOpenEnd);
          var fallbackId = window.setTimeout(finishOpen, 460);
        }
      });
    });
  }

  // -------------------------------------------------------------------------
  // 4.3. Плавающие кнопки мессенджеров: не перекрывают формы и карту
  // -------------------------------------------------------------------------

  function initFloatingContacts() {
    var widget = $('[data-floating-contacts]');
    if (!widget) return;

    // На небольших экранах кнопки не показываем поверх первого экрана,
    // чтобы не перекрывать заголовок, кнопки заказа и ссылки на классы.
    function updateTopState() {
      widget.classList.toggle('is-at-top', window.scrollY < window.innerHeight * 0.55);
    }

    updateTopState();
    window.addEventListener('scroll', updateTopState, { passive: true });

    var avoidTargets = $$('form[data-lead-form], .route-map, .faq-list');
    if (!avoidTargets.length || !('IntersectionObserver' in window)) return;

    var active = new Set();

    var observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) active.add(entry.target);
        else active.delete(entry.target);
      });
      widget.classList.toggle('is-suppressed', active.size > 0);
    }, {
      // Реагируем, когда форма, карта или список вопросов попадают в центральную часть экрана
      rootMargin: '-14% 0px -22% 0px',
      threshold: 0.08
    });

    avoidTargets.forEach(function (target) { observer.observe(target); });
  }

  // -------------------------------------------------------------------------
  // 5. Формы: валидация, отправка, WhatsApp
  // -------------------------------------------------------------------------

  function formatPhoneInput(value) {
    var digits = String(value || '').replace(/\D/g, '');
    if (!digits) return '';

    if (digits.charAt(0) === '8') digits = '7' + digits.slice(1);
    if (digits.charAt(0) !== '7') digits = '7' + digits;
    digits = digits.slice(0, 11);

    var result = '+7';
    if (digits.length > 1) result += ' (' + digits.slice(1, 4);
    if (digits.length >= 4) result += ')';
    if (digits.length > 4) result += ' ' + digits.slice(4, 7);
    if (digits.length > 7) result += '-' + digits.slice(7, 9);
    if (digits.length > 9) result += '-' + digits.slice(9, 11);
    return result;
  }

  function normalizePhone(value) {
    var digits = String(value || '').replace(/\D/g, '');
    if (digits.length === 10 && digits.charAt(0) === '9') return '7' + digits;
    if (digits.length === 11 && digits.charAt(0) === '8') return '7' + digits.slice(1);
    if (digits.length === 11 && digits.charAt(0) === '7') return digits;
    return null;
  }

  function formatDateForMessage(value) {
    if (!value) return '';
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return value;
    return match[3] + '.' + match[2] + '.' + match[1];
  }

  function getFieldError(field) {
    var name = field.name;
    var value = String(field.value || '').trim();

    switch (name) {
      case 'name':
        if (!value) return 'Пожалуйста, укажите имя';
        if (value.length < 2) return 'Имя должно содержать минимум 2 символа';
        if (value.length > 80) return 'Слишком длинное значение';
        return '';

      case 'phone':
        if (!value) return 'Пожалуйста, укажите телефон';
        if (!normalizePhone(value)) return 'Введите телефон в формате ' + PHONE_PLACEHOLDER;
        return '';

      case 'from':
        if (!value) return 'Укажите, откуда планируете поездку';
        if (value.length < 2) return 'Слишком короткое значение';
        if (value.length > 200) return 'Слишком длинное значение';
        return '';

      case 'to':
        if (!value) return 'Укажите, куда планируете поездку';
        if (value.length < 2) return 'Слишком короткое значение';
        if (value.length > 200) return 'Слишком длинное значение';
        return '';

      case 'date':
        if (value && value < getLocalDateIso()) return 'Дата поездки не может быть в прошлом';
        return '';

      case 'time':
        return '';

      case 'passengers':
        if (value && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 99)) {
          return 'Укажите число от 1 до 99';
        }
        return '';

      case 'comment':
        if (value.length > 1000) return 'Комментарий слишком длинный (до 1000 символов)';
        return '';

      default:
        return '';
    }
  }

  function getErrorElement(field) {
    var wrapper = field.closest ? field.closest('.field') : null;
    if (!wrapper) return null;
    return $('[data-field-error="' + field.name + '"]', wrapper);
  }

  function setFieldError(field, message) {
    var wrapper = field.closest ? field.closest('.field') : null;
    var errorEl = getErrorElement(field);

    if (wrapper) wrapper.classList.toggle('has-error', Boolean(message));
    field.setAttribute('aria-invalid', message ? 'true' : 'false');
    if (errorEl) errorEl.textContent = message || '';
  }

  function validateForm(form) {
    var firstInvalid = null;

    $$('[data-validate]', form).forEach(function (field) {
      var message = getFieldError(field);
      setFieldError(field, message);
      if (message && !firstInvalid) firstInvalid = field;
    });

    return { valid: !firstInvalid, firstInvalid: firstInvalid };
  }

  function collectFormData(form) {
    var formData = new FormData(form);
    var data = {};
    var fields = ['name', 'phone', 'from', 'to', 'date', 'time', 'passengers', 'carClass', 'comment', 'website'];

    fields.forEach(function (key) {
      var value = formData.get(key);
      data[key] = typeof value === 'string' ? value.trim() : '';
    });

    return data;
  }

  function buildLeadWhatsAppMessage(data) {
    var lines = [String(CONFIG.whatsappMessage || 'Здравствуйте! Хочу заказать автомобиль.')];
    var details = [];

    if (data.name) details.push('Имя: ' + data.name);
    if (data.phone) details.push('Телефон: ' + data.phone);
    if (data.from) details.push('Откуда: ' + data.from);
    if (data.to) details.push('Куда: ' + data.to);
    if (data.date) details.push('Дата поездки: ' + formatDateForMessage(data.date));
    if (data.time) details.push('Время поездки: ' + data.time);
    if (data.passengers) details.push('Пассажиров: ' + data.passengers);
    if (data.carClass) details.push('Класс автомобиля: ' + data.carClass);
    if (data.comment) details.push('Комментарий: ' + data.comment);

    if (details.length) {
      lines.push('');
      lines = lines.concat(details);
    }

    return lines.join('\n');
  }

  function showAlert(form, message) {
    var alert = $('[data-form-alert]', form);
    if (!alert) return;
    alert.textContent = message;
    alert.hidden = false;
  }

  function hideAlert(form) {
    var alert = $('[data-form-alert]', form);
    if (!alert) return;
    alert.hidden = true;
    alert.textContent = '';
  }

  function showSuccess(form) {
    var panel = $('[data-form-success]', form);
    if (!panel) return;
    panel.hidden = false;
    panel.classList.remove('is-animating');
    void panel.offsetWidth;
    panel.classList.add('is-animating');

    if (typeof panel.scrollIntoView === 'function') {
      panel.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'center'
      });
    }

    window.setTimeout(function () {
      try { panel.focus({ preventScroll: true }); } catch (error) { panel.focus(); }
    }, prefersReducedMotion() ? 0 : 350);
  }

  function hideSuccess(form) {
    var panel = $('[data-form-success]', form);
    if (!panel || panel.hidden) return;
    panel.hidden = true;
  }

  function setSubmitting(form, isSubmitting) {
    var submitBtn = $('[data-submit-btn]', form);
    var whatsappBtn = $('[data-whatsapp-send]', form);
    var state = $('[data-form-state]', form);

    form.dataset.submitting = isSubmitting ? 'true' : 'false';
    form.setAttribute('aria-busy', isSubmitting ? 'true' : 'false');

    if (submitBtn) {
      submitBtn.disabled = isSubmitting;
      submitBtn.classList.toggle('is-loading', isSubmitting);

      var label = $('.btn__label', submitBtn);
      if (label) {
        if (!submitBtn.dataset.originalLabel) {
          submitBtn.dataset.originalLabel = label.textContent;
        }
        label.textContent = isSubmitting ? 'Отправляем…' : submitBtn.dataset.originalLabel;
      }
    }

    if (whatsappBtn) whatsappBtn.disabled = isSubmitting;

    if (state) {
      state.textContent = isSubmitting ? 'Отправляем заявку…' : '';
    }
  }

  function openExternalLink(url) {
    var link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    window.setTimeout(function () { link.remove(); }, 500);
  }

  function initForm(form) {
    var whatsappBtn = $('[data-whatsapp-send]', form);
    var fields = $$('[data-validate]', form);

    // Минимальная дата поездки — сегодня
    $$('input[type="date"]', form).forEach(function (input) {
      input.setAttribute('min', getLocalDateIso());
    });

    fields.forEach(function (field) {
      // Форматирование телефона при вводе
      if (field.name === 'phone') {
        field.addEventListener('input', function () {
          var formatted = formatPhoneInput(field.value);
          if (formatted !== field.value) field.value = formatted;
        });
      }

      field.addEventListener('input', function () {
        hideAlert(form);
        hideSuccess(form);
        var wrapper = field.closest('.field');
        if (wrapper && wrapper.classList.contains('has-error')) {
          setFieldError(field, getFieldError(field));
        }
      });

      field.addEventListener('change', function () {
        hideAlert(form);
        var wrapper = field.closest('.field');
        if (wrapper && wrapper.classList.contains('has-error')) {
          setFieldError(field, getFieldError(field));
        }
      });

      field.addEventListener('blur', function () {
        // После успешной отправки форма очищается, а фокус переходит на панель
        // успеха — blur очищенного поля не должен снова показывать ошибку.
        var successPanel = $('[data-form-success]', form);
        if (form.dataset.submitting === 'true' || (successPanel && !successPanel.hidden)) return;

        if (field.name === 'phone' && field.value) {
          field.value = formatPhoneInput(field.value);
        }
        // Показываем ошибку при потере фокуса, если поле обязательное или уже заполнено
        if (field.required || String(field.value || '').trim()) {
          setFieldError(field, getFieldError(field));
        }
      });
    });

    form.addEventListener('submit', function (event) {
      event.preventDefault();

      if (form.dataset.submitting === 'true') return;

      hideAlert(form);
      hideSuccess(form);

      var result = validateForm(form);
      if (!result.valid) {
        if (result.firstInvalid) result.firstInvalid.focus();
        return;
      }

      var payload = collectFormData(form);
      setSubmitting(form, true);

      fetch('/api/lead', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify(payload)
      })
        .then(function (response) {
          return response.json()
            .catch(function () { return null; })
            .then(function (data) { return { response: response, data: data }; });
        })
        .then(function (result) {
          if (result.response.ok && result.data && result.data.success) {
            form.reset();
            $$('[data-validate]', form).forEach(function (field) { setFieldError(field, ''); });
            applyDefaultValues(form);
            showSuccess(form);
          } else {
            var message = (result.data && result.data.message)
              ? result.data.message
              : 'Не удалось отправить заявку. Попробуйте ещё раз или напишите нам в WhatsApp.';
            showAlert(form, message);
          }
        })
        .catch(function () {
          showAlert(form, 'Не удалось связаться с сервером. Проверьте подключение к интернету или напишите нам в WhatsApp.');
        })
        .finally(function () {
          setSubmitting(form, false);
        });
    });

    if (whatsappBtn) {
      whatsappBtn.addEventListener('click', function () {
        if (form.dataset.submitting === 'true') return;

        hideAlert(form);
        var result = validateForm(form);
        if (!result.valid) {
          if (result.firstInvalid) result.firstInvalid.focus();
          return;
        }

        var data = collectFormData(form);
        var message = buildLeadWhatsAppMessage(data);
        openExternalLink(buildWhatsAppUrl(message));
      });
    }
  }

  function initForms() {
    $$('form[data-lead-form]').forEach(initForm);
  }

  // -------------------------------------------------------------------------
  // Запуск
  // -------------------------------------------------------------------------

  function init() {
    applyConfig();
    initHeader();
    initMobileNav();
    applyCarClassFromUrl();
    initSmoothScroll();
    initReveal();
    initCounters();
    initReviews();
    initFaq();
    initFloatingContacts();
    initForms();

    // Если класс автомобиля выбран по ссылке и на странице есть форма —
    // мягко подсвечиваем её после загрузки
    if (window.location.search.indexOf('class=') !== -1 && document.getElementById('lead-form')) {
      window.setTimeout(highlightForm, 500);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Небольшой публичный API для отладки и автотестов (не содержит секретов)
  window.SITE_APP = {
    buildPhoneHref: buildPhoneHref,
    buildWhatsAppUrl: buildWhatsAppUrl,
    buildTelegramUrl: buildTelegramUrl,
    buildLeadWhatsAppMessage: buildLeadWhatsAppMessage,
    formatPhoneInput: formatPhoneInput,
    normalizePhone: normalizePhone,
    setCarClass: setCarClass,
    getConfig: function () { return CONFIG; }
  };
})();
