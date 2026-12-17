/**
 * Интерактивная карта направлений из Белгорода по России (Leaflet).
 *
 * Данные: public/assets/data/routes.json (координаты административных центров).
 * Стили: public/assets/css/route-map.css.
 * Тайлы: OpenStreetMap (© OpenStreetMap contributors), тёмное оформление — CSS-фильтр.
 */
(function () {
  'use strict';

  var DATA_URL = 'assets/data/routes.json';
  var TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var GOLD = '#D4AF37';
  var GOLD_HOVER = '#E5C158';
  var GOLD_DIM = '#B8952C';

  var LINE_BASE = { color: GOLD, weight: 1.05, opacity: 0.26 };
  var LINE_ACTIVE = { color: GOLD_HOVER, weight: 2.3, opacity: 0.95 };
  var LINE_DIM = { color: GOLD_DIM, weight: 0.8, opacity: 0.07 };

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function buildWhatsAppUrl(message) {
    if (window.SITE_APP && typeof window.SITE_APP.buildWhatsAppUrl === 'function') {
      return window.SITE_APP.buildWhatsAppUrl(message);
    }
    var config = window.SITE_CONFIG || {};
    var number = String(config.whatsappNumber || '').replace(/[^\dXx]/g, '');
    return 'https://wa.me/' + number + '?text=' + encodeURIComponent(message || config.whatsappMessage || '');
  }

  function showLoadError(root, loadingEl, message) {
    if (loadingEl) {
      loadingEl.classList.remove('is-hidden');
      loadingEl.classList.add('is-error');
      loadingEl.textContent = message;
    }
    if (root) root.classList.add('route-map--error');
  }

  function markerHtml(city, isOrigin) {
    var name = escapeHtml(city.name);
    if (isOrigin) {
      return '<span class="route-marker route-marker--origin" aria-hidden="true">' +
        '<span class="route-marker__ring"></span>' +
        '<span class="route-marker__ring route-marker__ring--delay"></span>' +
        '<span class="route-marker__dot"></span>' +
        '<span class="route-marker__label route-marker__label--origin">' + name + '</span>' +
        '</span>';
    }
    return '<span class="route-marker" aria-hidden="true">' +
      '<span class="route-marker__dot"></span>' +
      '<span class="route-marker__label">' + name + '</span>' +
      '</span>';
  }

  function initMap(mapEl, root, data) {
    var L = window.L;
    var loadingEl = root.querySelector('[data-map-loading]');
    var panel = root.querySelector('[data-route-panel]');
    var panelTitle = root.querySelector('[data-route-title]');
    var panelRegion = root.querySelector('[data-route-region]');
    var panelText = root.querySelector('[data-route-text]');
    var panelClose = root.querySelector('[data-route-close]');
    var formLink = root.querySelector('[data-route-form]');
    var waLink = root.querySelector('[data-route-whatsapp]');
    var homeBtn = root.querySelector('[data-map-home]');
    var fitBtn = root.querySelector('[data-map-fit]');

    var cities = Array.isArray(data && data.cities) ? data.cities : [];
    var origin = null;
    for (var i = 0; i < cities.length; i += 1) {
      if (cities[i].origin) { origin = cities[i]; break; }
    }
    if (!origin) origin = cities.filter(function (c) { return c.name === 'Белгород'; })[0];
    if (!origin || !cities.length) {
      showLoadError(root, loadingEl, 'Не удалось загрузить данные направлений. Обновите страницу.');
      return;
    }

    // Статистика в панели над картой
    var totalSubjects = cities.reduce(function (sum, c) { return sum + (Number(c.subjects) || 1); }, 0);
    var destinations = cities.length - 1;
    var subjectsEl = root.querySelector('[data-map-subjects]');
    var destEl = root.querySelector('[data-map-destinations]');
    if (subjectsEl) subjectsEl.textContent = String(totalSubjects);
    if (destEl) destEl.textContent = String(destinations);

    var map = L.map(mapEl, {
      zoomControl: false,
      attributionControl: false,
      minZoom: 1.25,
      maxZoom: 9,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      wheelPxPerZoomLevel: 90,
      worldCopyJump: false,
      fadeAnimation: !prefersReducedMotion(),
      zoomAnimation: !prefersReducedMotion(),
      markerZoomAnimation: !prefersReducedMotion()
    });

    L.control.zoom({
      position: 'topright',
      zoomInTitle: 'Приблизить',
      zoomOutTitle: 'Отдалить'
    }).addTo(map);

    // Тайлы OpenStreetMap; тёмный стиль задаётся CSS-фильтром для .leaflet-tile-pane.
    var tiles = L.tileLayer(TILE_URL, {
      minZoom: 1,
      maxZoom: 19,
      maxNativeZoom: 19,
      className: 'route-map__tile'
    }).addTo(map);

    var loadingHidden = false;
    function hideLoading() {
      if (loadingHidden) return;
      loadingHidden = true;
      if (loadingEl) loadingEl.classList.add('is-hidden');
    }
    tiles.once('load', hideLoading);
    window.setTimeout(hideLoading, 1500);

    var markers = [];
    var activeCity = null;
    var activeTrigger = null;

    // Маршруты и маркеры
    cities.forEach(function (city) {
      var isOrigin = Boolean(city.origin);
      var line = null;

      if (!isOrigin) {
        line = L.polyline([[origin.lat, origin.lng], [city.lat, city.lng]], {
          color: LINE_BASE.color,
          weight: LINE_BASE.weight,
          opacity: LINE_BASE.opacity,
          lineCap: 'round',
          interactive: false,
          className: 'route-line'
        }).addTo(map);
      }

      var icon = L.divIcon({
        className: 'route-marker-wrap' +
          (isOrigin ? ' route-marker-wrap--origin' : '') +
          (!isOrigin && city.major ? ' route-marker-wrap--major' : ''),
        html: markerHtml(city, isOrigin),
        iconSize: isOrigin ? [38, 38] : [28, 28],
        iconAnchor: isOrigin ? [19, 19] : [14, 14]
      });

      var marker = L.marker([city.lat, city.lng], {
        icon: icon,
        keyboard: true,
        title: city.name + ' — ' + city.region,
        alt: city.name + ' — ' + city.region,
        riseOnHover: true,
        zIndexOffset: isOrigin ? 1000 : (city.major ? 200 : 0)
      }).addTo(map);

      var el = marker.getElement();
      if (el) {
        el.setAttribute('role', 'button');
        el.setAttribute('aria-label', city.name + ' — ' + city.region + '. Открыть информацию о направлении');
      }

      marker.on('click', function (event) {
        if (event && event.originalEvent) L.DomEvent.stopPropagation(event.originalEvent);
        selectCity(city);
      });

      city._marker = marker;
      city._line = line;
      markers.push({ city: city, marker: marker, line: line });
    });

    function priority(city) {
      if (city === activeCity) return -3;
      if (city.origin) return -2;
      if (city.major) return -1 + cities.indexOf(city) / 1000; // крупные города — следующими в порядке данных
      return 100 + cities.indexOf(city);
    }

    function labelWidth(name) {
      return Math.min(146, Math.max(36, name.length * 6.5 + 16));
    }

    function rectsOverlap(a, b, pad) {
      return !(a.right + pad < b.left || a.left - pad > b.right || a.bottom + pad < b.top || a.top - pad > b.bottom);
    }

    /**
     * Показывает подписи городов без наложений:
     * — Белгород, выбранный город и крупные города видны всегда (если помещаются);
     * — остальные подписи появляются при приближении (zoom >= 4) по мере свободного места;
     * — при наведении/фокусе подпись любого маркера показывается через CSS.
     */
    function updateLabels() {
      var zoom = map.getZoom();
      var size = map.getSize();
      var bounds = map.getBounds();
      var placed = [];
      var candidates = markers.map(function (item) { return item.city; }).sort(function (a, b) {
        return priority(a) - priority(b);
      });

      candidates.forEach(function (city) {
        var el = city._marker.getElement();
        if (!el) return;
        var label = el.querySelector('.route-marker__label');
        if (!label) return;

        var latlng = city._marker.getLatLng();
        var inBounds = bounds.contains(latlng);
        var pt = map.latLngToContainerPoint(latlng);
        var width = labelWidth(city.name);
        var rect = {
          left: pt.x - width / 2,
          right: pt.x + width / 2,
          top: pt.y - 36,
          bottom: pt.y - 12
        };
        var isActive = city === activeCity;
        var fits = inBounds && rect.left >= -4 && rect.right <= size.x + 4 && rect.top >= -4 && rect.bottom <= size.y + 4;
        var show = false;

        if (isActive) {
          show = inBounds;
        } else if (!fits) {
          show = false;
        } else if (city.origin) {
          show = true;
        } else if (city.major) {
          show = !placed.some(function (r) { return rectsOverlap(rect, r, 4); });
        } else if (zoom >= 4) {
          show = !placed.some(function (r) { return rectsOverlap(rect, r, 4); });
        }

        if (show && !isActive) placed.push(rect);
        el.classList.toggle('is-label-visible', show);
      });
    }

    function setLineState(line, state) {
      if (!line) return;
      var el = line.getElement ? line.getElement() : line._path;
      if (el) el.classList.toggle('is-active', state === 'active');
      if (state === 'active') line.setStyle(LINE_ACTIVE);
      else if (state === 'dim') line.setStyle(LINE_DIM);
      else line.setStyle(LINE_BASE);
    }

    function getBaseZIndex(city) {
      return city.origin ? 1000 : (city.major ? 200 : 0);
    }

    function hidePanel() {
      if (panel) panel.hidden = true;
    }

    function showPanel(city) {
      if (!panel) return;
      var isOrigin = Boolean(city.origin);
      if (panelTitle) panelTitle.textContent = city.name;
      if (panelRegion) panelRegion.textContent = city.region;
      if (panelText) {
        panelText.textContent = isOrigin
          ? 'Белгород — главная точка отправления. Организуем поездки по городу, области и междугородним направлениям по всей России. Уточнить возможность поездки можно у нашего менеджера.'
          : 'Поездки из Белгорода ' + city.to + '. Уточнить возможность поездки можно у нашего менеджера.';
      }

      if (formLink) {
        formLink.setAttribute('href', '#lead-form');
        formLink.setAttribute('data-route-city', city.name);
        formLink.setAttribute('data-route-to', isOrigin ? '' : city.to);
        formLink.setAttribute('data-route-origin', isOrigin ? '1' : '0');
      }

      if (waLink) {
        var message = isOrigin
          ? 'Здравствуйте! Хочу уточнить возможность поездки из Белгорода.'
          : 'Здравствуйте! Интересует поездка из Белгорода ' + city.to + '. Подскажите, пожалуйста, возможность и стоимость.';
        waLink.setAttribute('href', buildWhatsAppUrl(message));
      }

      panel.hidden = false;
    }

    function clearSelection() {
      activeCity = null;
      activeTrigger = null;
      markers.forEach(function (item) {
        var el = item.marker.getElement();
        if (el) el.classList.remove('is-active');
        item.marker.setZIndexOffset(getBaseZIndex(item.city));
        if (item.line) setLineState(item.line, 'base');
      });
      root.classList.remove('is-selected');
      hidePanel();
      updateLabels();
    }

    function selectCity(city) {
      if (!city) return;

      if (activeCity === city) {
        showPanel(city);
        return;
      }

      activeCity = city;
      activeTrigger = city._marker.getElement();
      var isOrigin = Boolean(city.origin);

      markers.forEach(function (item) {
        var el = item.marker.getElement();
        if (el) el.classList.remove('is-active');

        if (isOrigin) {
          if (item.city === city && el) el.classList.add('is-active');
          item.marker.setZIndexOffset(getBaseZIndex(item.city));
          if (item.line) setLineState(item.line, 'base');
          return;
        }

        if (item.city === city) {
          if (el) el.classList.add('is-active');
          item.marker.setZIndexOffset(3000);
          if (item.line) setLineState(item.line, 'active');
        } else {
          item.marker.setZIndexOffset(getBaseZIndex(item.city));
          if (item.line) setLineState(item.line, 'dim');
        }
      });

      root.classList.add('is-selected');
      showPanel(city);
      updateLabels();

      // На смартфонах подсказка находится под картой — прокручиваем к ней,
      // если она оказалась за пределами экрана.
      if (panel && window.innerWidth <= 767) {
        window.setTimeout(function () {
          if (panel.hidden) return;
          try {
            panel.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
          } catch (error) { /* старые браузеры */ }
        }, 60);
      }
    }

    function markerBounds() {
      return L.latLngBounds(cities.map(function (c) { return [c.lat, c.lng]; }));
    }

    function fitPadding() {
      var narrow = mapEl.clientWidth < 640;
      return {
        paddingTopLeft: [narrow ? 10 : 46, narrow ? 12 : 30],
        paddingBottomRight: [narrow ? 10 : 46, narrow ? 12 : 30]
      };
    }

    function fitRussia(animate) {
      var opts = fitPadding();
      opts.animate = Boolean(animate) && !prefersReducedMotion();
      opts.duration = 0.8;
      map.fitBounds(markerBounds(), opts);
    }

    // Начальный вид: вся Россия
    fitRussia(false);

    // Кнопки управления
    if (homeBtn) {
      homeBtn.addEventListener('click', function () {
        clearSelection();
        var target = [origin.lat, origin.lng];
        if (prefersReducedMotion()) {
          map.setView(target, 6.5, { animate: false });
        } else {
          map.flyTo(target, 6.5, { duration: 0.9 });
        }
      });
    }

    if (fitBtn) {
      fitBtn.addEventListener('click', function () {
        clearSelection();
        fitRussia(true);
      });
    }

    if (panelClose) {
      panelClose.addEventListener('click', function () {
        var trigger = activeTrigger;
        clearSelection();
        if (trigger && document.contains(trigger)) {
          try { trigger.focus({ preventScroll: true }); } catch (error) { trigger.focus(); }
        }
      });
    }

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && panel && !panel.hidden) {
        var trigger = activeTrigger;
        clearSelection();
        if (trigger && document.contains(trigger)) {
          try { trigger.focus({ preventScroll: true }); } catch (error) { trigger.focus(); }
        }
      }
    });

    // Клик по пустому месту карты закрывает подсказку
    map.on('click', function () {
      if (activeCity) clearSelection();
    });

    // «Уточнить поездку»: подставляем город в быструю форму и даём main.js плавно прокрутить к #lead-form
    if (formLink) {
      formLink.addEventListener('click', function () {
        var isOrigin = formLink.getAttribute('data-route-origin') === '1';
        var cityName = formLink.getAttribute('data-route-city') || '';
        if (isOrigin || !cityName) return;

        var toInput = document.getElementById('quick-to');
        if (toInput) {
          toInput.value = cityName;
          toInput.dispatchEvent(new Event('input', { bubbles: true }));
        }

        var commentInput = document.getElementById('quick-comment');
        if (commentInput) {
          var existing = commentInput.value.trim();
          if (!existing || existing.indexOf('Интересует направление:') === 0) {
            commentInput.value = 'Интересует направление: Белгород — ' + cityName + '.';
            commentInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
      });
    }

    map.on('zoomend moveend', updateLabels);

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(function () {
        map.invalidateSize();
        updateLabels();
      }, 140);
    });

    window.requestAnimationFrame(function () {
      map.invalidateSize();
      updateLabels();
    });

    window.addEventListener('load', function () {
      map.invalidateSize();
      updateLabels();
      hideLoading();
    });
  }

  function boot() {
    var mapEl = document.getElementById('route-map');
    if (!mapEl) return;

    var root = mapEl.closest ? mapEl.closest('[data-route-map]') : null;
    if (!root) root = mapEl.parentNode;
    var loadingEl = root.querySelector ? root.querySelector('[data-map-loading]') : null;

    if (typeof window.L === 'undefined') {
      showLoadError(root, loadingEl, 'Не удалось загрузить библиотеку карты. Обновите страницу и попробуйте снова.');
      return;
    }

    fetch(DATA_URL, { headers: { 'Accept': 'application/json' } })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
      })
      .then(function (data) {
        initMap(mapEl, root, data);
      })
      .catch(function () {
        showLoadError(root, loadingEl, 'Не удалось загрузить карту направлений. Обновите страницу или напишите нам в WhatsApp — подскажем маршрут.');
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
