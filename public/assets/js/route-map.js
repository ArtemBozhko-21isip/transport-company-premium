/**
 * Интерактивная карта направлений из Белгорода по России (Leaflet).
 *
 * Возможности:
 *  — векторная тёмная подложка Natural Earth с русскими подписями (без внешних тайлов и ключей);
 *  — дуги общего обзора направлений и подписи городов без наложений;
 *  — при выборе города строится реальный автомобильный маршрут через OSRM
 *    (public FOSSGIS instance routing.openstreetmap.de, без API-ключа);
 *  — панель города, «Уточнить поездку», WhatsApp, возврат к обзору.
 *
 * Данные: public/assets/data/routes.json, public/assets/data/basemap.json.
 * Стили: public/assets/css/route-map.css.
 */
(function () {
  'use strict';

  // ?v=2 сбрасывает старые версии данных из кеша браузеров после обновления сайта
  var ROUTES_URL = 'assets/data/routes.json?v=2';
  var BASEMAP_URL = 'assets/data/basemap.json?v=2';

  // Публичный демо-сервер OSRM (FOSSGIS). Для высоконагруженного проекта лучше
  // поднять собственный OSRM/GraphHopper/Valhalla и заменить этот адрес.
  var ROUTING_URL = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/';
  var ROUTING_TIMEOUT_MS = 20000;

  var ALL_LABELS_MIN_ZOOM = 4.0;
  var MAJOR_LABELS_MIN_ZOOM = 2.2;

  var ARC_STYLES = {
    base: { color: '#D4AF37', weight: 0.95, opacity: 0.28 },
    hover: { color: '#E5C158', weight: 1.6, opacity: 0.78 },
    dim: { color: '#B8952C', weight: 0.65, opacity: 0.05 },
    dimHover: { color: '#D4AF37', weight: 1.0, opacity: 0.24 }
  };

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

  function fetchJson(url) {
    return fetch(url, { headers: { 'Accept': 'application/json' } }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    });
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

  /**
   * Точки квадратичной дуги Белгород → город (для общего обзора направлений).
   * Дуги — только визуализация географии; реальный автомобильный маршрут строится отдельно через OSRM.
   */
  function buildArcPoints(origin, city) {
    var dLng = city.lng - origin.lng;
    var dLat = city.lat - origin.lat;
    var dist = Math.sqrt(dLng * dLng + dLat * dLat);
    if (dist < 0.001) return [[origin.lat, origin.lng], [city.lat, city.lng]];

    // Единое направление изгиба (влево от направления движения) + ограничение амплитуды
    var nx = -dLat / dist;
    var ny = dLng / dist;
    var bend = Math.min(10, dist * 0.11);
    var ctrlLat = (origin.lat + city.lat) / 2 + ny * bend;
    var ctrlLng = (origin.lng + city.lng) / 2 + nx * bend;

    var steps = dist > 40 ? 28 : (dist > 10 ? 20 : 12);
    var points = [];
    for (var i = 0; i <= steps; i += 1) {
      var t = i / steps;
      var k = 1 - t;
      points.push([
        k * k * origin.lat + 2 * k * t * ctrlLat + t * t * city.lat,
        k * k * origin.lng + 2 * k * t * ctrlLng + t * t * city.lng
      ]);
    }
    return points;
  }

  // ---------- Упрощение геометрии маршрута (Douglas-Peucker) ----------

  function sqSegDist(p, a, b) {
    var x = a[0], y = a[1];
    var dx = b[0] - x, dy = b[1] - y;
    if (dx !== 0 || dy !== 0) {
      var t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
      if (t > 1) { x = b[0]; y = b[1]; } else if (t > 0) { x += dx * t; y += dy * t; }
    }
    dx = p[0] - x; dy = p[1] - y;
    return dx * dx + dy * dy;
  }

  function simplifyLine(points, tolerance) {
    var n = points.length;
    if (n <= 2) return points.slice();
    var sqTol = tolerance * tolerance;
    var keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    var stack = [[0, n - 1]];

    while (stack.length) {
      var seg = stack.pop();
      var a = seg[0], b = seg[1];
      if (b <= a + 1) continue;
      var maxSq = -1, maxIdx = -1;
      for (var i = a + 1; i < b; i += 1) {
        var d = sqSegDist(points[i], points[a], points[b]);
        if (d > maxSq) { maxSq = d; maxIdx = i; }
      }
      if (maxSq > sqTol) {
        keep[maxIdx] = 1;
        stack.push([a, maxIdx], [maxIdx, b]);
      }
    }

    var out = [];
    for (var j = 0; j < n; j += 1) {
      if (keep[j]) out.push(points[j]);
    }
    return out;
  }

  function formatDistance(meters) {
    var km = Math.round(Number(meters) / 1000);
    return String(km).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0') + '\u00A0км';
  }

  function formatDuration(seconds) {
    var totalMinutes = Math.max(0, Math.round(Number(seconds) / 60));
    var days = Math.floor(totalMinutes / 1440);
    var hours = Math.floor((totalMinutes % 1440) / 60);
    var minutes = totalMinutes % 60;

    if (days > 0) {
      return days + '\u00A0сут' + (hours > 0 ? '\u00A0' + hours + '\u00A0ч' : '');
    }
    if (hours > 0) {
      return hours + '\u00A0ч' + (minutes > 0 ? '\u00A0' + minutes + '\u00A0мин' : '');
    }
    return minutes + '\u00A0мин';
  }

  // ---------- Инициализация карты ----------

  function initMap(mapEl, root, data, basemap) {
    var L = window.L;
    var loadingEl = root.querySelector('[data-map-loading]');
    var panel = root.querySelector('[data-route-panel]');
    var panelTitle = root.querySelector('[data-route-title]');
    var panelRegion = root.querySelector('[data-route-region]');
    var panelText = root.querySelector('[data-route-text]');
    var panelClose = root.querySelector('[data-route-close]');
    var formLink = root.querySelector('[data-route-form]');
    var waLink = root.querySelector('[data-route-whatsapp]');
    var routeInfo = root.querySelector('[data-route-info]');
    var routeStatus = root.querySelector('[data-route-status]');
    var routeMeta = root.querySelector('[data-route-meta]');
    var routeRetry = root.querySelector('[data-route-retry]');
    var overviewBtn = root.querySelector('[data-route-overview]');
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

    // Статистика и пояснение разницы между числом субъектов и направлений
    var totalSubjects = cities.reduce(function (sum, c) { return sum + (Number(c.subjects) || 1); }, 0);
    var destinations = cities.length - 1;
    var subjectsEl = root.querySelector('[data-map-subjects]');
    var destEl = root.querySelector('[data-map-destinations]');
    if (subjectsEl) subjectsEl.textContent = String(totalSubjects);
    if (destEl) destEl.textContent = String(destinations);
    var explainEl = root.querySelector('[data-map-explain] span');
    if (explainEl) {
      explainEl.textContent = totalSubjects + ' субъектов РФ и ' + destinations + ' направлений: Москва и Санкт-Петербург — административные центры двух субъектов каждый, а Белгород — точка отправления.';
    }

    var map = L.map(mapEl, {
      zoomControl: false,
      attributionControl: false,
      minZoom: 1.25,
      maxZoom: 8,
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

    // Панели слоёв: подложка → реки/озёра → дуги → геоподписи → автомобильный маршрут → маркеры городов
    var paneDefs = { basePane: 210, waterPane: 220, arcsPane: 300, labelPane: 430, routePane: 450 };
    Object.keys(paneDefs).forEach(function (name) {
      var pane = map.createPane(name);
      pane.style.zIndex = String(paneDefs[name]);
      pane.style.pointerEvents = 'none';
    });

    // ---------- Векторная подложка Natural Earth (русские названия) ----------

    var geoLabels = [];

    if (basemap) {
      var baseRenderer = L.svg({ pane: 'basePane', padding: 0.7 });
      if (basemap.countries && basemap.countries.features) {
        L.geoJSON(basemap.countries, {
          pane: 'basePane',
          renderer: baseRenderer,
          interactive: false,
          style: function (feature) {
            var isRussia = feature.properties && feature.properties.iso === 'RUS';
            return {
              color: isRussia ? 'rgba(212,175,55,0.38)' : 'rgba(145,160,180,0.16)',
              weight: isRussia ? 0.9 : 0.55,
              opacity: 1,
              fillColor: isRussia ? '#111922' : '#0F151D',
              fillOpacity: 1,
              lineJoin: 'round'
            };
          }
        }).addTo(map);
      }

      var waterRenderer = L.svg({ pane: 'waterPane', padding: 0.7 });
      if (basemap.lakes && basemap.lakes.features && basemap.lakes.features.length) {
        L.geoJSON(basemap.lakes, {
          pane: 'waterPane',
          renderer: waterRenderer,
          interactive: false,
          style: function () {
            return { color: 'rgba(126,155,180,0.22)', weight: 0.6, fillColor: '#080C11', fillOpacity: 1 };
          }
        }).addTo(map);
      }
      if (basemap.rivers && basemap.rivers.features && basemap.rivers.features.length) {
        L.geoJSON(basemap.rivers, {
          pane: 'waterPane',
          renderer: waterRenderer,
          interactive: false,
          style: function () {
            return { color: 'rgba(110,145,172,0.34)', weight: 0.8, opacity: 0.75, fillOpacity: 0 };
          }
        }).addTo(map);
      }

      (basemap.labels || []).forEach(function (label) {
        if (!label || !label.name || !isFinite(label.lat) || !isFinite(label.lng)) return;
        var cls = 'geo-label-wrap geo-label-wrap--' + label.kind + (label.iso === 'RUS' ? ' geo-label-wrap--russia' : '');
        var html = '<span class="geo-label geo-label--' + label.kind + '">' + escapeHtml(label.name) + '</span>';
        var marker = L.marker([label.lat, label.lng], {
          pane: 'labelPane',
          icon: L.divIcon({ className: cls, html: html, iconSize: [0, 0], iconAnchor: [0, 0] }),
          interactive: false,
          keyboard: false
        }).addTo(map);
        geoLabels.push({ label: label, marker: marker });
      });
    }

    // ---------- Маршруты общего обзора (дуги) и маркеры городов ----------

    var arcsRenderer = L.svg({ pane: 'arcsPane', padding: 0.6 });
    var routeRenderer = L.svg({ pane: 'routePane', padding: 0.8 });
    var routeLayer = L.layerGroup().addTo(map);

    var markers = [];
    var routes = [];
    var activeCity = null;
    var hoverCity = null;
    var activeTrigger = null;
    var routeRequestId = 0;
    var routeAbort = null;
    var routeState = 'idle';

    cities.forEach(function (city) {
      var isOrigin = Boolean(city.origin);
      var line = null;

      if (!isOrigin) {
        line = L.polyline(buildArcPoints(origin, city), {
          pane: 'arcsPane',
          renderer: arcsRenderer,
          color: ARC_STYLES.base.color,
          weight: ARC_STYLES.base.weight,
          opacity: ARC_STYLES.base.opacity,
          lineCap: 'round',
          interactive: false,
          smoothFactor: 0.6,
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

      marker.on('mouseover', function () {
        if (hoverCity !== city) {
          hoverCity = city;
          refreshArcStyles();
        }
      });

      marker.on('mouseout', function () {
        if (hoverCity === city) {
          hoverCity = null;
          refreshArcStyles();
        }
      });

      city._marker = marker;
      city._line = line;
      markers.push({ city: city, marker: marker, line: line });
      if (line) routes.push({ city: city, line: line });
    });

    // ---------- Состояния дуг ----------

    function applyArcState(line, state) {
      if (!line) return;
      line.setStyle(ARC_STYLES[state] || ARC_STYLES.base);
    }

    function refreshArcStyles() {
      var routeMode = activeCity && !activeCity.origin;
      routes.forEach(function (item) {
        var state = 'base';
        if (routeMode) {
          state = (item.city === hoverCity && item.city !== activeCity) ? 'dimHover' : 'dim';
        } else if (!activeCity || activeCity.origin) {
          state = item.city === hoverCity ? 'hover' : 'base';
        }
        applyArcState(item.line, state);
      });
    }

    // ---------- Подписи: города + русские географические названия ----------

    function labelWidthFor(name) {
      return Math.min(146, Math.max(36, name.length * 6.5 + 16));
    }

    function rectsOverlap(a, b, pad) {
      return !(a.right + pad < b.left || a.left - pad > b.right || a.bottom + pad < b.top || a.top - pad > b.bottom);
    }

    function geoMinZoom(label) {
      if (label.kind === 'country') {
        if (label.iso === 'RUS') return 1.2;
        return Math.max(2, Math.min(5, Number(label.minZoom) || 2));
      }
      if (label.kind === 'ocean') return 1.5;
      return Number(label.minZoom) || 3;
    }

    function geoPriority(label) {
      if (label.iso === 'RUS') return 0;
      if (label.kind === 'region') return 1;
      if (label.kind === 'ocean') return 2;
      if (label.kind === 'sea') return 3;
      if (label.kind === 'lake') return 4;
      return 10 + (Number(label.rank) || 5);
    }

    function cityPriority(city) {
      if (city === activeCity) return -3;
      if (city.origin) return -2;
      if (city.major) return -1 + cities.indexOf(city) / 1000;
      return 100 + cities.indexOf(city);
    }

    function updateLabels() {
      var zoom = map.getZoom();
      var size = map.getSize();
      var bounds = map.getBounds();
      var placedLabels = [];
      var markerDots = [];

      // Кнопки масштаба не должны перекрывать подписи
      var controlBlock = null;
      var zoomControl = root.querySelector('.leaflet-control-zoom');
      if (zoomControl) {
        var controlRect = zoomControl.getBoundingClientRect();
        var mapRect = mapEl.getBoundingClientRect();
        if (controlRect.width && controlRect.height) {
          controlBlock = {
            left: controlRect.left - mapRect.left - 4,
            right: controlRect.right - mapRect.left + 4,
            top: controlRect.top - mapRect.top - 4,
            bottom: controlRect.bottom - mapRect.top + 4
          };
        }
      }

      // 1. Городские подписи (приоритет: выбранный, Белгород, крупные, остальные при приближении)
      var candidates = markers.map(function (item) { return item.city; }).sort(function (a, b) {
        return cityPriority(a) - cityPriority(b);
      });

      // Сначала фиксируем габариты всех маркеров (нужны, чтобы геоподписи их не перекрывали)
      markers.forEach(function (item) {
        var latlng = item.marker.getLatLng();
        if (!bounds.contains(latlng)) return;
        var pt = map.latLngToContainerPoint(latlng);
        markerDots.push({ left: pt.x - 8, right: pt.x + 8, top: pt.y - 8, bottom: pt.y + 8 });
      });

      candidates.forEach(function (city) {
        var el = city._marker.getElement();
        if (!el) return;
        var label = el.querySelector('.route-marker__label');
        if (!label) return;

        var latlng = city._marker.getLatLng();
        var inBounds = bounds.contains(latlng);
        var pt = map.latLngToContainerPoint(latlng);
        var width = label.offsetWidth || labelWidthFor(city.name);
        var iconHalf = city.origin ? 19 : 14;
        var rect = {
          left: pt.x - width / 2,
          right: pt.x + width / 2,
          top: pt.y - 36,
          bottom: pt.y - 12
        };
        var isActive = city === activeCity;
        var align = '';

        // У краёв карты подпись прижимается к маркеру, чтобы не обрезаться
        if (inBounds && rect.left < 4) {
          rect.left = pt.x - iconHalf;
          rect.right = rect.left + width;
          align = 'left';
        } else if (inBounds && rect.right > size.x - 4) {
          rect.right = pt.x + iconHalf;
          rect.left = rect.right - width;
          align = 'right';
        }

        var fits = inBounds && rect.left >= -2 && rect.right <= size.x + 2 && rect.top >= -4 && rect.bottom <= size.y + 4;
        var underControl = Boolean(controlBlock && rectsOverlap(rect, controlBlock, 0));
        var show = false;

        if (isActive) {
          show = inBounds;
        } else if (!fits || underControl) {
          show = false;
        } else if (city.origin) {
          show = !placedLabels.some(function (r) { return rectsOverlap(rect, r, 3); });
        } else if (city.major) {
          show = zoom >= MAJOR_LABELS_MIN_ZOOM && !placedLabels.some(function (r) { return rectsOverlap(rect, r, 4); });
        } else if (zoom >= ALL_LABELS_MIN_ZOOM) {
          show = !placedLabels.some(function (r) { return rectsOverlap(rect, r, 4); });
        }

        if (show && !isActive) placedLabels.push(rect);
        el.classList.toggle('is-label-visible', show);
        el.classList.toggle('is-label-left', show && align === 'left');
        el.classList.toggle('is-label-right', show && align === 'right');
      });

      // 2. Русские географические подписи (страны, моря, регионы, озёра)
      var blocked = placedLabels.concat(markerDots);
      if (controlBlock) blocked.push(controlBlock);
      geoLabels.slice().sort(function (a, b) {
        return geoPriority(a.label) - geoPriority(b.label);
      }).forEach(function (item) {
        var el = item.marker.getElement();
        if (!el) return;
        var labelEl = el.querySelector('.geo-label');
        var show = false;

        if (labelEl && zoom >= geoMinZoom(item.label)) {
          var latlng = item.marker.getLatLng();
          if (bounds.contains(latlng)) {
            var pt = map.latLngToContainerPoint(latlng);
            var w = labelEl.offsetWidth || (item.label.name.length * 6.5 + 8);
            var h = labelEl.offsetHeight || 16;
            var rect = { left: pt.x - w / 2, right: pt.x + w / 2, top: pt.y - h / 2, bottom: pt.y + h / 2 };
            var fits = rect.left >= 2 && rect.right <= size.x - 2 && rect.top >= 2 && rect.bottom <= size.y - 2;
            if (fits && !blocked.some(function (r) { return rectsOverlap(rect, r, 4); })) {
              show = true;
              blocked.push(rect);
            }
          }
        }
        el.classList.toggle('is-visible', show);
      });
    }

    // ---------- Панель города и маршрут ----------

    function setRouteInfo(state, statusText, metaText, showRetry) {
      if (!routeInfo) return;
      routeInfo.hidden = state === 'hidden';
      routeInfo.classList.toggle('is-loading', state === 'loading');
      routeInfo.classList.toggle('is-success', state === 'success');
      routeInfo.classList.toggle('is-error', state === 'error');
      if (routeStatus) routeStatus.textContent = statusText || '';
      if (routeMeta) {
        routeMeta.hidden = !metaText;
        routeMeta.textContent = metaText || '';
      }
      if (routeRetry) routeRetry.hidden = !showRetry;
    }

    function hidePanel() {
      if (panel) panel.hidden = true;
    }

    function setEndpointClasses(city, enabled) {
      if (!city || !city._marker) return;
      var el = city._marker.getElement();
      if (!el) return;
      el.classList.toggle('is-route-start', enabled && Boolean(city.origin));
      el.classList.toggle('is-route-end', enabled && !city.origin);
    }

    function clearRouteVisuals() {
      routeRequestId += 1;
      if (routeAbort) {
        try { routeAbort.abort(); } catch (error) { /* ignore */ }
        routeAbort = null;
      }
      routeLayer.clearLayers();
      routeState = 'idle';
      markers.forEach(function (item) {
        setEndpointClasses(item.city, false);
      });
    }

    function removeAllEndpointClasses() {
      markers.forEach(function (item) { setEndpointClasses(item.city, false); });
    }

    function getBaseZIndex(city) {
      return city.origin ? 1000 : (city.major ? 200 : 0);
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

      // Для Белгорода блок маршрута не нужен; для города он обновится в startRouting()
      if (isOrigin) setRouteInfo('hidden', '', '', false);

      panel.hidden = false;
    }

    function clearSelection() {
      clearRouteVisuals();
      activeCity = null;
      activeTrigger = null;
      hoverCity = null;
      setRouteInfo('hidden', '', '', false);
      markers.forEach(function (item) {
        var el = item.marker.getElement();
        if (el) el.classList.remove('is-active');
        item.marker.setZIndexOffset(getBaseZIndex(item.city));
      });
      root.classList.remove('is-selected');
      hidePanel();
      refreshArcStyles();
      updateLabels();
    }

    function routePadding() {
      var narrow = mapEl.clientWidth < 768;
      if (narrow) {
        // Сверху справа находятся кнопки масштаба — оставляем место для конечной точки и подписи
        return { paddingTopLeft: [26, 104], paddingBottomRight: [34, 30] };
      }
      // Слева внизу открыта панель города, справа сверху — кнопки масштаба
      return { paddingTopLeft: [50, 40], paddingBottomRight: [76, 300] };
    }

    function drawRoute(city, coordinates, distance, duration) {
      var latlngs = [];
      for (var idx = 0; idx < coordinates.length; idx += 1) {
        var c = coordinates[idx];
        if (!Array.isArray(c) || c.length < 2) continue;
        latlngs.push([Number(c[1]), Number(c[0])]);
      }
      if (latlngs.length < 2) throw new Error('empty_geometry');

      // Упрощаем геометрию для быстрого рендера, сохраняя форму дорог
      var span = Math.hypot(city.lng - origin.lng, city.lat - origin.lat);
      var tolerance = span > 25 ? 0.025 : (span > 6 ? 0.012 : 0.004);
      var simplified = simplifyLine(latlngs, tolerance);
      if (simplified.length < 2) simplified = latlngs;

      routeLayer.clearLayers();

      var glow = L.polyline(simplified, {
        pane: 'routePane',
        renderer: routeRenderer,
        color: '#D4AF37',
        weight: 11,
        opacity: 0.18,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
        className: 'route-path-glow'
      });
      var core = L.polyline(simplified, {
        pane: 'routePane',
        renderer: routeRenderer,
        color: '#F2D77F',
        weight: 3.4,
        opacity: 0.96,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
        className: 'route-path'
      });
      routeLayer.addLayer(glow);
      routeLayer.addLayer(core);

      removeAllEndpointClasses();
      setEndpointClasses(origin, true);
      setEndpointClasses(city, true);

      var parts = [];
      if (isFinite(distance) && distance > 0) parts.push(formatDistance(distance));
      if (isFinite(duration) && duration > 0) parts.push(formatDuration(duration) + '\u00A0в пути');
      var meta = parts.length
        ? 'Ориентировочно: ' + parts.join(' · ') + '. Оценка OSRM, без учёта остановок и пробок.'
        : '';

      routeState = 'success';
      setRouteInfo('success', 'Автомобильный маршрут по дорогам построен', meta, false);

      // Показываем маршрут целиком, не пряча его под панелью
      var bounds = L.latLngBounds(simplified);
      var pad = routePadding();
      pad.animate = !prefersReducedMotion();
      pad.duration = 0.8;
      map.fitBounds(bounds, pad);
    }

    function showRouteError() {
      routeLayer.clearLayers();
      removeAllEndpointClasses();
      routeState = 'error';
      setRouteInfo(
        'error',
        'Не удалось построить автомобильный маршрут по дорогам. Сервис маршрутизации временно недоступен или маршрут не найден. Уточните возможность поездки у менеджера или попробуйте позже.',
        '',
        true
      );
    }

    function startRouting(city) {
      if (!city || city.origin) return;

      clearRouteVisuals();
      routeState = 'loading';
      setRouteInfo('loading', 'Строим автомобильный маршрут по дорогам…', '', false);

      var requestId = routeRequestId;
      var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      routeAbort = controller;

      var timeoutId = window.setTimeout(function () {
        if (controller) {
          try { controller.abort(); } catch (error) { /* ignore */ }
        }
      }, ROUTING_TIMEOUT_MS);

      var url = ROUTING_URL +
        origin.lng + ',' + origin.lat + ';' +
        city.lng + ',' + city.lat +
        '?overview=full&geometries=geojson&steps=false&alternatives=false';

      var options = { headers: { 'Accept': 'application/json' } };
      if (controller) options.signal = controller.signal;

      fetch(url, options)
        .then(function (response) {
          if (!response.ok) throw new Error('routing_http_' + response.status);
          return response.json();
        })
        .then(function (payload) {
          window.clearTimeout(timeoutId);
          if (requestId !== routeRequestId) return; // запрос устарел (выбран другой город / закрыта панель)
          if (routeAbort === controller) routeAbort = null;

          if (!payload || payload.code !== 'Ok' || !Array.isArray(payload.routes) || !payload.routes.length) {
            throw new Error('route_not_found');
          }
          var route = payload.routes[0];
          var coordinates = route && route.geometry && route.geometry.coordinates;
          if (!Array.isArray(coordinates) || coordinates.length < 2) throw new Error('empty_geometry');

          drawRoute(city, coordinates, Number(route.distance), Number(route.duration));
        })
        .catch(function () {
          window.clearTimeout(timeoutId);
          if (requestId !== routeRequestId) return; // отменённый предыдущий запрос — не показываем ошибку
          if (routeAbort === controller) routeAbort = null;
          showRouteError();
        });
    }

    function selectCity(city) {
      if (!city) return;

      if (activeCity === city) {
        if (!city.origin && routeState === 'error') {
          hoverCity = null;
          refreshArcStyles();
          startRouting(city);
        } else {
          showPanel(city);
        }
        return;
      }

      // Сбрасываем предыдущий маршрут и активные классы
      clearRouteVisuals();
      activeCity = city;
      hoverCity = null;
      activeTrigger = city._marker.getElement();
      var isOrigin = Boolean(city.origin);

      markers.forEach(function (item) {
        var el = item.marker.getElement();
        if (el) el.classList.remove('is-active');
        if (item.city === city) {
          if (el) el.classList.add('is-active');
          item.marker.setZIndexOffset(3000);
        } else {
          item.marker.setZIndexOffset(getBaseZIndex(item.city));
        }
      });

      root.classList.add('is-selected');
      refreshArcStyles();
      showPanel(city);
      updateLabels();

      if (!isOrigin) {
        startRouting(city);
      } else {
        setRouteInfo('hidden', '', '', false);
      }

      // На смартфонах подсказка находится под картой — прокручиваем к ней,
      // если она оказалась за пределами экрана.
      if (panel && window.innerWidth <= 767) {
        window.setTimeout(function () {
          if (panel.hidden) return;
          try {
            panel.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
          } catch (error) { /* старые браузеры */ }
        }, 80);
      }
    }

    // ---------- Кнопки управления ----------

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

    function goToOverview() {
      clearSelection();
      fitRussia(true);
    }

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

    if (fitBtn) fitBtn.addEventListener('click', goToOverview);
    if (overviewBtn) overviewBtn.addEventListener('click', goToOverview);

    if (routeRetry) {
      routeRetry.addEventListener('click', function () {
        if (activeCity && !activeCity.origin) startRouting(activeCity);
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

    // Начальный вид: вся Россия
    fitRussia(false);

    window.requestAnimationFrame(function () {
      map.invalidateSize();
      updateLabels();
      if (loadingEl) loadingEl.classList.add('is-hidden');
    });

    window.addEventListener('load', function () {
      map.invalidateSize();
      updateLabels();
      if (loadingEl) loadingEl.classList.add('is-hidden');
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

    Promise.all([
      fetchJson(ROUTES_URL),
      fetchJson(BASEMAP_URL).catch(function () { return null; })
    ])
      .then(function (results) {
        initMap(mapEl, root, results[0], results[1]);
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
